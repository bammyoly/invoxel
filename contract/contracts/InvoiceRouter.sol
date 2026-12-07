// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ITUSD8} from "./interfaces/ITUSD8.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title InvoiceRouter
/// @notice Single and itemized stablecoin invoices settled in tUSD8 on the
///         QDay Aevum testnet (chain 44005).
///
/// @dev Roles — note the naming, it trips people up:
///
///        creator   — issues the invoice and receives the funds
///        recipient — *receives the invoice*, i.e. the party who must pay it
///
///      Lifecycle: PENDING → PAID (all items settled) | CANCELLED | EXPIRED
///
/// ── Three settlement rails ───────────────────────────────────────────────
///
///   1. DIRECT        payItem / payItems
///                    Payer approves tUSD8 first, then calls. Payer pays gas.
///                    msg.sender must be the recipient.
///
///   2. PERMIT        payWithPermit
///                    Recipient signs an EIP-2612 permit off-chain. Collapses
///                    approve+pay into one transaction. Authority comes from
///                    the signature, not msg.sender — so a relayer can submit
///                    it and the recipient pays no gas.
///
///   3. AUTHORIZATION payWithAuthorization
///                    Recipient signs an EIP-3009 ReceiveWithAuthorization
///                    off-chain. No prior approval, no allowance left behind.
///                    A relayer submits and pays the tQDAY. **The recipient
///                    needs zero gas token to settle an invoice.**
///
///      Rails 2 and 3 never read msg.sender for authority. The tUSD8 contract
///      recovers the signer itself and reverts if it is not `inv.recipient`,
///      so a relayer cannot redirect, re-price, or replay a payment.
contract InvoiceRouter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    enum InvoiceStatus { PENDING, PAID, CANCELLED, EXPIRED }
    enum InvoiceType   { SINGLE, MULTI }
    enum Rail          { DIRECT, PERMIT, AUTHORIZATION }

    struct InvoiceItem {
        uint256 amount;       // 6-dp tUSD8
        address paidBy;       // 20 ─┐
        uint64  paidAt;       //  8  ├─ one slot
        bool    paid;         //  1 ─┘
        string  description;
    }

    struct Invoice {
        // Slot 0
        bytes32       id;
        // Slot 1: 20 + 8 + 4 = 32
        address       creator;
        uint64        createdAt;
        uint32        itemCount;
        // Slot 2: 20 + 8 + 4 = 32
        address       recipient;
        uint64        dueAt;        // 0 = no deadline
        uint32        paidItems;
        // Slot 3
        uint128       totalAmount;  // sum of all item amounts
        uint128       paidAmount;   // sum of settled item amounts
        // Slot 4: 1 + 1
        InvoiceType   kind;
        InvoiceStatus status;
        // Dynamic
        string        title;
        string        memo;
    }

    // -------------------------------------------------------------------------
    // Constants
    // -------------------------------------------------------------------------

    uint256 public constant MAX_ITEMS  = 50;
    uint256 public constant MAX_AMOUNT = type(uint128).max;
    string  public constant VERSION    = "1.0.0";

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------

    ITUSD8 public immutable token;

    mapping(bytes32 => Invoice)                         private _invoices;
    mapping(bytes32 => mapping(uint256 => InvoiceItem)) private _items;
    mapping(address => bytes32[])                       private _creatorInvoices;
    mapping(address => bytes32[])                       private _recipientInvoices;
    mapping(address => uint256)                         private _userNonce;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    //
    // Amounts are public on Aevum, so they are emitted directly. The indexer
    // never has to call back into the contract to render an invoice — one
    // eth_getLogs pass is enough. (This is the one concrete win from dropping
    // FHE: with encrypted handles the indexer could not do this.)

    event SingleInvoiceCreated(
        bytes32 indexed invoiceId,
        address indexed creator,
        address indexed recipient,
        uint256 amount,
        uint256 dueAt,
        string  title
    );

    event MultiInvoiceCreated(
        bytes32 indexed invoiceId,
        address indexed creator,
        address indexed recipient,
        uint256 itemCount,
        uint256 totalAmount,
        uint256 dueAt,
        string  title
    );

    event InvoiceItemPaid(
        bytes32 indexed invoiceId,
        uint256 indexed itemIndex,
        address indexed payer,
        uint256 amount,
        Rail    rail,
        uint256 paidAt
    );

    event InvoicePaid(
        bytes32 indexed invoiceId,
        address indexed payer,
        uint256 totalPaid,
        uint256 paidAt
    );

    event InvoiceCancelled(bytes32 indexed invoiceId, address indexed by);
    event InvoiceExpired(bytes32 indexed invoiceId);
    event InvoiceMemoUpdated(bytes32 indexed invoiceId, string newMemo);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error NotFound(bytes32 invoiceId);
    error NotCreator(bytes32 invoiceId);
    error NotAuthorizedPayer(bytes32 invoiceId);
    error AlreadyPaid(bytes32 invoiceId);
    error AlreadyCancelled(bytes32 invoiceId);
    error AlreadyExpired(bytes32 invoiceId);
    error ItemAlreadyPaid(bytes32 invoiceId, uint256 itemIndex);
    error ItemOutOfBounds(bytes32 invoiceId, uint256 itemIndex);
    error InvalidItemCount();
    error TooManyItems(uint256 provided, uint256 max);
    error Expired(bytes32 invoiceId);
    error NotYetExpired(bytes32 invoiceId);
    error ZeroRecipient();
    error InvalidRecipient();
    error ZeroAmount();
    error AmountTooLarge(uint256 amount);
    error DuplicateItemIndex(uint256 itemIndex);
    error AuthorizationValueMismatch(uint256 expected, uint256 provided);
    error SingleInvoiceNoBatch();

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(ITUSD8 _token) {
        if (address(_token) == address(0)) revert ZeroRecipient();
        token = _token;
    }

    // =========================================================================
    // CREATION
    // =========================================================================

    /// @notice Issue a single-line invoice against a named recipient.
    /// @param recipient The party who must pay. Funds flow recipient → creator.
    /// @param amount    6-dp tUSD8 amount, must be > 0.
    /// @param dueAt     Unix seconds. 0 means no deadline.
    function createSingleInvoice(
        address         recipient,
        uint256         amount,
        string calldata title,
        string calldata memo,
        uint256         dueAt
    ) external returns (bytes32 invoiceId) {
        _validateRecipient(recipient);
        _validateAmount(amount);

        invoiceId = _newId();

        Invoice storage inv = _invoices[invoiceId];
        inv.id          = invoiceId;
        inv.creator     = msg.sender;
        inv.createdAt   = uint64(block.timestamp);
        inv.itemCount   = 1;
        inv.recipient   = recipient;
        inv.dueAt       = uint64(dueAt);
        inv.totalAmount = uint128(amount);
        inv.kind        = InvoiceType.SINGLE;
        inv.status      = InvoiceStatus.PENDING;
        inv.title       = title;
        inv.memo        = memo;

        _items[invoiceId][0] = InvoiceItem({
            amount:      amount,
            paidBy:      address(0),
            paidAt:      0,
            paid:        false,
            description: title
        });

        _creatorInvoices[msg.sender].push(invoiceId);
        _recipientInvoices[recipient].push(invoiceId);

        emit SingleInvoiceCreated(invoiceId, msg.sender, recipient, amount, dueAt, title);
    }

    /// @notice Issue an itemized invoice. The recipient may settle line items
    ///         individually or in a batch.
    function createMultiInvoice(
        address           recipient,
        string[] calldata descriptions,
        uint256[] calldata amounts,
        string calldata   title,
        string calldata   memo,
        uint256           dueAt
    ) external returns (bytes32 invoiceId) {
        _validateRecipient(recipient);

        uint256 count = descriptions.length;
        if (count == 0)                 revert InvalidItemCount();
        if (count != amounts.length)    revert InvalidItemCount();
        if (count > MAX_ITEMS)          revert TooManyItems(count, MAX_ITEMS);

        invoiceId = _newId();

        uint256 total;
        for (uint256 i = 0; i < count; i++) {
            uint256 amt = amounts[i];
            _validateAmount(amt);
            total += amt;

            _items[invoiceId][i] = InvoiceItem({
                amount:      amt,
                paidBy:      address(0),
                paidAt:      0,
                paid:        false,
                description: descriptions[i]
            });
        }
        if (total > MAX_AMOUNT) revert AmountTooLarge(total);

        Invoice storage inv = _invoices[invoiceId];
        inv.id          = invoiceId;
        inv.creator     = msg.sender;
        inv.createdAt   = uint64(block.timestamp);
        inv.itemCount   = uint32(count);
        inv.recipient   = recipient;
        inv.dueAt       = uint64(dueAt);
        inv.totalAmount = uint128(total);
        inv.kind        = InvoiceType.MULTI;
        inv.status      = InvoiceStatus.PENDING;
        inv.title       = title;
        inv.memo        = memo;

        _creatorInvoices[msg.sender].push(invoiceId);
        _recipientInvoices[recipient].push(invoiceId);

        emit MultiInvoiceCreated(invoiceId, msg.sender, recipient, count, total, dueAt, title);
    }

    // =========================================================================
    // RAIL 1 — DIRECT (payer holds an allowance and pays their own gas)
    // =========================================================================

    /// @notice Settle one line item. Requires a prior tUSD8 approval.
    function payItem(bytes32 invoiceId, uint256 itemIndex)
        external nonReentrant
    {
        Invoice storage inv = _loadPayable(invoiceId);
        if (msg.sender != inv.recipient) revert NotAuthorizedPayer(invoiceId);

        uint256[] memory idx = new uint256[](1);
        idx[0] = itemIndex;

        uint256 total = _markItemsPaid(inv, invoiceId, idx, inv.recipient, Rail.DIRECT);
        IERC20(address(token)).safeTransferFrom(inv.recipient, inv.creator, total);
        _finalize(inv, invoiceId, inv.recipient);
    }

    /// @notice Settle several line items in one transaction (MULTI only).
    function payItems(bytes32 invoiceId, uint256[] calldata itemIndexes)
        external nonReentrant
    {
        Invoice storage inv = _loadPayable(invoiceId);
        if (inv.kind == InvoiceType.SINGLE) revert SingleInvoiceNoBatch();
        if (msg.sender != inv.recipient)    revert NotAuthorizedPayer(invoiceId);

        uint256 total = _markItemsPaid(inv, invoiceId, itemIndexes, inv.recipient, Rail.DIRECT);
        IERC20(address(token)).safeTransferFrom(inv.recipient, inv.creator, total);
        _finalize(inv, invoiceId, inv.recipient);
    }

    // =========================================================================
    // RAIL 2 — PERMIT (EIP-2612: one transaction, relayable)
    // =========================================================================

    /// @notice Settle items using an off-chain EIP-2612 permit signed by the
    ///         recipient. Removes the separate approve step.
    /// @dev    Authority is the signature, not msg.sender: `permit` reverts
    ///         unless (v,r,s) was signed by `inv.recipient`. A relayer may
    ///         therefore submit this and absorb the gas.
    ///
    ///         `permit` is wrapped in try/catch so a front-run permit (someone
    ///         else submitting the same signature first) does not brick the
    ///         payment — if the allowance already exists we simply proceed.
    function payWithPermit(
        bytes32            invoiceId,
        uint256[] calldata itemIndexes,
        uint256            permitValue,
        uint256            deadline,
        uint8              v,
        bytes32            r,
        bytes32            s
    ) external nonReentrant {
        Invoice storage inv = _loadPayable(invoiceId);
        address payer = inv.recipient;

        try token.permit(payer, address(this), permitValue, deadline, v, r, s) {
            // allowance granted
        } catch {
            // Already granted (replayed or front-run). The transferFrom below
            // is the real check — if there is no allowance it reverts there.
        }

        uint256 total = _markItemsPaid(inv, invoiceId, itemIndexes, payer, Rail.PERMIT);
        IERC20(address(token)).safeTransferFrom(payer, inv.creator, total);
        _finalize(inv, invoiceId, payer);
    }

    // =========================================================================
    // RAIL 3 — AUTHORIZATION (EIP-3009: gasless for the payer)
    // =========================================================================

    /// @notice Settle items using an off-chain EIP-3009 ReceiveWithAuthorization
    ///         signed by the recipient. **The recipient spends no tQDAY.**
    ///
    /// @dev    Funds take two hops — payer → this contract → creator — because
    ///         tUSD8 requires `to == msg.sender` on receiveWithAuthorization.
    ///         That constraint is exactly what makes this rail safe: the
    ///         authorization can only ever be redeemed by this contract, so it
    ///         cannot be front-run, redirected, or replayed elsewhere.
    ///
    ///         The contract never holds a balance across transactions: whatever
    ///         it pulls in, it forwards in the same call.
    ///
    /// @param value Must equal the sum of the items being settled, so no dust
    ///              is ever stranded in this contract.
    function payWithAuthorization(
        bytes32            invoiceId,
        uint256[] calldata itemIndexes,
        uint256            value,
        uint256            validAfter,
        uint256            validBefore,
        bytes32            nonce,
        uint8              v,
        bytes32            r,
        bytes32            s
    ) external nonReentrant {
        Invoice storage inv = _loadPayable(invoiceId);
        address payer = inv.recipient;

        uint256 total = _markItemsPaid(inv, invoiceId, itemIndexes, payer, Rail.AUTHORIZATION);
        if (value != total) revert AuthorizationValueMismatch(total, value);

        // Reverts unless (v,r,s) was signed by `payer` over exactly these terms.
        token.receiveWithAuthorization(
            payer, address(this), value, validAfter, validBefore, nonce, v, r, s
        );

        IERC20(address(token)).safeTransfer(inv.creator, total);
        _finalize(inv, invoiceId, payer);
    }

    // =========================================================================
    // LIFECYCLE
    // =========================================================================

    /// @notice Creator cancels an invoice that has not been settled.
    function cancelInvoice(bytes32 invoiceId) external {
        Invoice storage inv = _getInvoice(invoiceId);
        if (inv.creator != msg.sender) revert NotCreator(invoiceId);
        _requirePending(inv);
        inv.status = InvoiceStatus.CANCELLED;
        emit InvoiceCancelled(invoiceId, msg.sender);
    }

    /// @notice Anyone may flag an overdue invoice as EXPIRED. Permissionless so
    ///         the indexer can tidy up without the creator being online.
    function markExpired(bytes32 invoiceId) external {
        Invoice storage inv = _getInvoice(invoiceId);
        _requirePending(inv);
        if (inv.dueAt == 0 || block.timestamp <= inv.dueAt) revert NotYetExpired(invoiceId);
        inv.status = InvoiceStatus.EXPIRED;
        emit InvoiceExpired(invoiceId);
    }

    /// @notice Creator may revise the memo while the invoice is still open.
    function updateMemo(bytes32 invoiceId, string calldata newMemo) external {
        Invoice storage inv = _getInvoice(invoiceId);
        if (inv.creator != msg.sender) revert NotCreator(invoiceId);
        _requirePending(inv);
        inv.memo = newMemo;
        emit InvoiceMemoUpdated(invoiceId, newMemo);
    }

    // =========================================================================
    // READS
    // =========================================================================

    function getInvoice(bytes32 invoiceId)
        external view
        returns (
            address       creator,
            address       recipient,
            InvoiceType   kind,
            InvoiceStatus status,
            string memory title,
            string memory memo,
            uint256       createdAt,
            uint256       dueAt,
            uint256       itemCount,
            uint256       paidItems,
            uint256       totalAmount,
            uint256       paidAmount
        )
    {
        Invoice storage inv = _invoices[invoiceId];
        if (inv.creator == address(0)) revert NotFound(invoiceId);
        return (
            inv.creator, inv.recipient, inv.kind, inv.status,
            inv.title, inv.memo,
            uint256(inv.createdAt), uint256(inv.dueAt),
            uint256(inv.itemCount), uint256(inv.paidItems),
            uint256(inv.totalAmount), uint256(inv.paidAmount)
        );
    }

    function getItem(bytes32 invoiceId, uint256 itemIndex)
        external view
        returns (string memory description, uint256 amount, bool paid, address paidBy, uint256 paidAt)
    {
        Invoice storage inv = _invoices[invoiceId];
        if (inv.creator == address(0))  revert NotFound(invoiceId);
        if (itemIndex >= inv.itemCount) revert ItemOutOfBounds(invoiceId, itemIndex);
        InvoiceItem storage it = _items[invoiceId][itemIndex];
        return (it.description, it.amount, it.paid, it.paidBy, uint256(it.paidAt));
    }

    /// @notice Fetch every line item at once — saves N round-trips on the
    ///         single public Aevum RPC.
    function getAllItems(bytes32 invoiceId)
        external view
        returns (
            string[]  memory descriptions,
            uint256[] memory amounts,
            bool[]    memory paidStatus,
            address[] memory paidByList,
            uint256[] memory paidAtList
        )
    {
        Invoice storage inv = _invoices[invoiceId];
        if (inv.creator == address(0)) revert NotFound(invoiceId);

        uint256 n = inv.itemCount;
        descriptions = new string[](n);
        amounts      = new uint256[](n);
        paidStatus   = new bool[](n);
        paidByList   = new address[](n);
        paidAtList   = new uint256[](n);

        for (uint256 i = 0; i < n; i++) {
            InvoiceItem storage it = _items[invoiceId][i];
            descriptions[i] = it.description;
            amounts[i]      = it.amount;
            paidStatus[i]   = it.paid;
            paidByList[i]   = it.paidBy;
            paidAtList[i]   = uint256(it.paidAt);
        }
    }

    /// @notice Amount still owed. Useful for the "pay the rest" button and for
    ///         sizing a permit or EIP-3009 authorization off-chain.
    function getOutstanding(bytes32 invoiceId) external view returns (uint256) {
        Invoice storage inv = _invoices[invoiceId];
        if (inv.creator == address(0)) revert NotFound(invoiceId);
        return uint256(inv.totalAmount) - uint256(inv.paidAmount);
    }

    /// @notice Sum of the given unpaid items — exactly the `value` to sign for
    ///         payWithAuthorization.
    function quoteItems(bytes32 invoiceId, uint256[] calldata itemIndexes)
        external view returns (uint256 total)
    {
        Invoice storage inv = _invoices[invoiceId];
        if (inv.creator == address(0)) revert NotFound(invoiceId);
        for (uint256 i = 0; i < itemIndexes.length; i++) {
            uint256 idx = itemIndexes[i];
            if (idx >= inv.itemCount) revert ItemOutOfBounds(invoiceId, idx);
            InvoiceItem storage it = _items[invoiceId][idx];
            if (it.paid) revert ItemAlreadyPaid(invoiceId, idx);
            total += it.amount;
        }
    }

    function invoiceExists(bytes32 invoiceId) external view returns (bool) {
        return _invoices[invoiceId].creator != address(0);
    }

    /// @notice Status including an un-flagged expiry, so the UI does not need
    ///         anyone to have called markExpired first.
    function getEffectiveStatus(bytes32 invoiceId) external view returns (InvoiceStatus) {
        Invoice storage inv = _invoices[invoiceId];
        if (inv.creator == address(0)) revert NotFound(invoiceId);
        if (inv.status == InvoiceStatus.PENDING && inv.dueAt != 0 && block.timestamp > inv.dueAt) {
            return InvoiceStatus.EXPIRED;
        }
        return inv.status;
    }

    function getCreatorInvoices(address creator) external view returns (bytes32[] memory) {
        return _creatorInvoices[creator];
    }

    function getRecipientInvoices(address recipient) external view returns (bytes32[] memory) {
        return _recipientInvoices[recipient];
    }

    function getCreatorInvoiceCount(address creator) external view returns (uint256) {
        return _creatorInvoices[creator].length;
    }

    function getRecipientInvoiceCount(address recipient) external view returns (uint256) {
        return _recipientInvoices[recipient].length;
    }

    function getCreatorInvoicesPaginated(address creator, uint256 offset, uint256 limit)
        external view returns (bytes32[] memory page, uint256 total)
    {
        return _paginate(_creatorInvoices[creator], offset, limit);
    }

    function getRecipientInvoicesPaginated(address recipient, uint256 offset, uint256 limit)
        external view returns (bytes32[] memory page, uint256 total)
    {
        return _paginate(_recipientInvoices[recipient], offset, limit);
    }

    // =========================================================================
    // INTERNALS
    // =========================================================================

    /// @dev Marks items settled and accrues the total. Runs entirely before any
    ///      token call (checks-effects-interactions), so a malicious token
    ///      re-entering would find every item already flagged paid.
    function _markItemsPaid(
        Invoice storage inv,
        bytes32         invoiceId,
        uint256[] memory itemIndexes,
        address         payer,
        Rail            rail
    ) internal returns (uint256 total) {
        uint256 len = itemIndexes.length;
        if (len == 0) revert InvalidItemCount();

        uint64 ts = uint64(block.timestamp);

        for (uint256 k = 0; k < len; k++) {
            uint256 idx = itemIndexes[k];
            if (idx >= inv.itemCount) revert ItemOutOfBounds(invoiceId, idx);

            InvoiceItem storage item = _items[invoiceId][idx];
            // A repeated index inside one call is caught here: the first pass
            // flags it paid, the second sees `paid` and reverts.
            if (item.paid) revert ItemAlreadyPaid(invoiceId, idx);

            item.paid   = true;
            item.paidBy = payer;
            item.paidAt = ts;

            total += item.amount;
            inv.paidItems++;

            emit InvoiceItemPaid(invoiceId, idx, payer, item.amount, rail, block.timestamp);
        }

        inv.paidAmount += uint128(total);
    }

    /// @dev Closes the invoice once every item is settled.
    function _finalize(Invoice storage inv, bytes32 invoiceId, address payer) internal {
        if (inv.paidItems == inv.itemCount) {
            inv.status = InvoiceStatus.PAID;
            emit InvoicePaid(invoiceId, payer, uint256(inv.paidAmount), block.timestamp);
        }
    }

    function _loadPayable(bytes32 invoiceId) internal view returns (Invoice storage inv) {
        inv = _getInvoice(invoiceId);
        _requirePending(inv);
        if (inv.dueAt != 0 && block.timestamp > inv.dueAt) revert Expired(invoiceId);
    }

    function _validateRecipient(address recipient) internal view {
        if (recipient == address(0))    revert ZeroRecipient();
        if (recipient == msg.sender)    revert InvalidRecipient();
        if (recipient == address(this)) revert InvalidRecipient();
    }

    function _validateAmount(uint256 amount) internal pure {
        if (amount == 0)          revert ZeroAmount();
        if (amount > MAX_AMOUNT)  revert AmountTooLarge(amount);
    }

    function _newId() internal returns (bytes32) {
        return keccak256(abi.encodePacked(
            block.chainid, address(this), msg.sender, block.timestamp, _userNonce[msg.sender]++
        ));
    }

    function _getInvoice(bytes32 id) internal view returns (Invoice storage inv) {
        inv = _invoices[id];
        if (inv.creator == address(0)) revert NotFound(id);
    }

    function _requirePending(Invoice storage inv) internal view {
        if (inv.status == InvoiceStatus.PAID)      revert AlreadyPaid(inv.id);
        if (inv.status == InvoiceStatus.CANCELLED) revert AlreadyCancelled(inv.id);
        if (inv.status == InvoiceStatus.EXPIRED)   revert AlreadyExpired(inv.id);
    }

    function _paginate(bytes32[] storage all, uint256 offset, uint256 limit)
        internal view returns (bytes32[] memory page, uint256 total)
    {
        total = all.length;
        if (offset >= total) return (new bytes32[](0), total);
        uint256 end     = offset + limit > total ? total : offset + limit;
        uint256 pageLen = end - offset;
        page = new bytes32[](pageLen);
        for (uint256 i = 0; i < pageLen; i++) {
            page[i] = all[offset + i];
        }
    }
}
