import { BaseError, ContractFunctionRevertedError } from 'viem';
import { ApiError, badRequest } from './errors.js';

/**
 * Turns a viem revert into something an API client — or an LLM agent — can act
 * on, instead of a multi-line dump of ABI internals.
 *
 * Keyed on the contract's custom errors so the mapping stays honest: if
 * InvoiceRouter gains an error, it falls through to the generic branch rather
 * than being silently mislabelled.
 */
const MESSAGES = {
  NotFound: () => ['Invoice not found', 'NOT_FOUND', 404],
  NotCreator: () => ['Only the invoice creator can do that', 'NOT_CREATOR', 403],
  NotAuthorizedPayer: () => ['Only the named recipient can pay this invoice', 'NOT_PAYER', 403],
  AlreadyPaid: () => ['Invoice is already paid', 'ALREADY_PAID', 409],
  AlreadyCancelled: () => ['Invoice was cancelled', 'CANCELLED', 409],
  AlreadyExpired: () => ['Invoice has expired', 'EXPIRED', 409],
  ItemAlreadyPaid: (a) => [
    `Line item ${a?.[1] ?? '?'} is already paid`,
    'ITEM_ALREADY_PAID',
    409,
  ],
  ItemOutOfBounds: (a) => [`Line item ${a?.[1] ?? '?'} does not exist`, 'BAD_ITEM', 400],
  InvalidItemCount: () => ['Invalid number of line items', 'BAD_ITEMS', 400],
  TooManyItems: (a) => [`Too many line items (max ${a?.[1] ?? 50})`, 'TOO_MANY_ITEMS', 400],
  Expired: () => ['Invoice is past its due date', 'EXPIRED', 409],
  NotYetExpired: () => ['Invoice is not overdue yet', 'NOT_OVERDUE', 400],
  ZeroRecipient: () => ['Recipient address is required', 'BAD_RECIPIENT', 400],
  InvalidRecipient: () => ['Invalid recipient address', 'BAD_RECIPIENT', 400],
  ZeroAmount: () => ['Amount must be greater than zero', 'BAD_AMOUNT', 400],
  AmountTooLarge: () => ['Amount is too large', 'BAD_AMOUNT', 400],
  SingleInvoiceNoBatch: () => [
    'This invoice has a single line — pay it directly rather than as a batch',
    'NO_BATCH',
    400,
  ],
  AuthorizationValueMismatch: (a) => [
    `Signed amount does not match the amount due (expected ${a?.[0] ?? '?'}, got ${a?.[1] ?? '?'})`,
    'VALUE_MISMATCH',
    400,
  ],
  // tUSD8
  InvalidSignature: () => [
    'Signature is not from the invoice recipient',
    'BAD_SIGNATURE',
    400,
  ],
  AuthorizationExpired: () => ['Authorization has expired', 'AUTH_EXPIRED', 400],
  AuthorizationAlreadyUsed: () => ['Authorization has already been used', 'AUTH_USED', 409],
  ERC20InsufficientAllowance: () => [
    'Insufficient tUSD8 allowance — approve the router first',
    'NO_ALLOWANCE',
    400,
  ],
  ERC20InsufficientBalance: () => ['Insufficient tUSD8 balance', 'NO_BALANCE', 400],
};

export function decodeRevert(err) {
  if (err instanceof ApiError) return err;

  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    const name = revert?.data?.errorName;
    if (name) {
      const build = MESSAGES[name];
      if (build) {
        const [message, code, status] = build(revert.data.args);
        return new ApiError(status, message, code);
      }
      return badRequest(`Contract rejected the call: ${name}`, 'CONTRACT_REVERT');
    }
    if (err.shortMessage) return badRequest(err.shortMessage, 'CHAIN_ERROR');
  }

  return err;
}

/** Wrap a chain-touching async call so callers get clean errors. */
export async function mapRevert(fn) {
  try {
    return await fn();
  } catch (e) {
    throw decodeRevert(e);
  }
}
