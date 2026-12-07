// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title ITUSD8
/// @notice Minimal interface for the tUSD8 stablecoin on QDay Aevum testnet
///         (0x456569838f1d43009A91ebA4263147Afd7233483, 6 decimals).
///
/// @dev tUSD8 is a Circle FiatToken V2 fork. Verified on-chain against
///      chain 44005 on 2026-11-30:
///
///        name()            = "tUSD8"
///        symbol()          = "tUSD8"
///        decimals()        = 6
///        version()         = "2"
///        DOMAIN_SEPARATOR  = 0x7838e6c4...658022
///
///      All three EIP-712 typehashes match the canonical definitions exactly,
///      so standard off-chain signing works without any vendor quirks:
///
///        PERMIT_TYPEHASH                      0x6e71edae...6126c9
///        TRANSFER_WITH_AUTHORIZATION_TYPEHASH 0x7c7c6cdb...1a2267
///        RECEIVE_WITH_AUTHORIZATION_TYPEHASH  0xd099cc98...413de8
interface ITUSD8 is IERC20 {
    // ── Metadata ─────────────────────────────────────────────────────────────

    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);

    // ── EIP-2612 ─────────────────────────────────────────────────────────────

    /// @notice Owner signs an allowance off-chain; anyone may submit it.
    /// @dev Lets a payer settle in a single transaction (no separate approve),
    ///      and lets a relayer submit on the payer's behalf.
    function permit(
        address owner,
        address spender,
        uint256 value,
        uint256 deadline,
        uint8   v,
        bytes32 r,
        bytes32 s
    ) external;

    function nonces(address owner) external view returns (uint256);

    // ── EIP-3009 ─────────────────────────────────────────────────────────────

    /// @notice Pull `value` from `from` to `to`, authorized by `from`'s signature.
    /// @dev The token requires `to == msg.sender`, which makes this front-run
    ///      proof: only the intended recipient contract can redeem the
    ///      authorization. This is what makes the gasless rail safe — see
    ///      InvoiceRouter.payWithAuthorization.
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8   v,
        bytes32 r,
        bytes32 s
    ) external;

    /// @notice True once a given (authorizer, nonce) pair has been used.
    function authorizationState(address authorizer, bytes32 nonce)
        external view returns (bool);

    function DOMAIN_SEPARATOR() external view returns (bytes32);
}
