// A transaction request that leaves the fee payer unset (E-09, m13). Pure
// module.
//
// The Solana Pay specification (solana-foundation/pay 8e1b87c, SPEC.md, "POST
// Response") covers a transaction whose signatures are empty: the application
// should set the fee payer to the account in the request, or to the zero
// value, and the wallet must ignore the fee payer in the transaction and set
// it to the account in the request. limen does that for the zero value, so
// the card shows, the simulation runs and the wallet signs one transaction,
// with the user's wallet as its fee payer.
//
// The zero value is the key of 32 zero bytes, which is also the System
// Program's address. The message is rebuilt by these rules:
//
// - The user's wallet goes first, as the fee payer, a writable signer. If the
//   transaction already names it, it keeps that one place.
// - Every other static account keeps the role its place in the message gave
//   it, and the order within each role.
// - The zero key loses the fee payer's place. It stays as a read-only account
//   if an instruction runs it as a program. If an instruction names it as an
//   account, it keeps the writable signer role its place gave it, so the
//   rebuilt transaction needs a signature no wallet can give, and the
//   pre-flight holds it (cosigner-missing).
// - Account indexes are renumbered to match; indexes into lookup tables move
//   by the change in the number of static accounts.
// - Every signature is left empty, one per required signer.
//
// A transaction with any signature, or with another fee payer, is left as it
// was sent.

import { decodePublicKey } from "./base58.ts";
import { encodeTransaction } from "./encode.ts";
import { SYSTEM_PROGRAM } from "./programs.ts";
import {
  parseTransaction,
  type ParsedTransaction,
  type WireProblem,
} from "./wire.ts";

/** The zero value the specification allows for an unset fee payer. */
export const UNSET_FEE_PAYER = SYSTEM_PROGRAM;

/**
 * The transaction, read with the zero key as its fee payer, when it leaves
 * the fee payer unset and carries no signature; otherwise null.
 */
export function readUnsetFeePayer(bytes: Uint8Array): ParsedTransaction | null {
  const parsed = parseTransaction(bytes, { feePayerUnset: true });
  if (!parsed.ok) return null;
  const { signatures, message } = parsed.transaction;
  if (message.staticKeys[0] !== UNSET_FEE_PAYER) return null;
  if (signatures.some((signature) => signature.some((byte) => byte !== 0))) {
    return null;
  }
  return parsed.transaction;
}

interface Entry {
  readonly address: string;
  readonly signer: boolean;
  readonly writable: boolean;
  /** The index in the message as sent; null for a wallet added as fee payer. */
  readonly was: number | null;
}

const group = (entry: Entry): number =>
  (entry.signer ? 0 : 2) + (entry.writable ? 0 : 1);

/** A message holds at most this many accounts, static and looked up. */
const MAX_ACCOUNT_KEYS = 256;

/** A header byte counts at most this many required signatures. */
const MAX_SIGNERS = 255;

export type Rebuilt =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | {
      readonly ok: false;
      readonly problem: WireProblem | "unusable-fee-payer";
    };

/**
 * The transaction from readUnsetFeePayer, rebuilt with user as fee payer.
 * Adding the wallet can push the message past 256 accounts, or past 255
 * required signatures; the rebuild then refuses it as malformed, as the
 * parser would refuse the rebuilt bytes. An all-zero or unreadable user is
 * refused as unusable-fee-payer rather than thrown.
 */
export function withFeePayer(
  transaction: ParsedTransaction,
  user: string,
): Rebuilt {
  if (
    typeof user !== "string" ||
    decodePublicKey(user) === null ||
    user === UNSET_FEE_PAYER
  ) {
    return { ok: false, problem: "unusable-fee-payer" };
  }
  const { message } = transaction;
  const { header, staticKeys, instructions } = message;
  if (new Set(staticKeys).size !== staticKeys.length) {
    return { ok: false, problem: "duplicate-key" };
  }
  const count = staticKeys.length;
  const writableSigners =
    header.numRequiredSignatures - header.numReadonlySignedAccounts;
  const firstReadonly = count - header.numReadonlyUnsignedAccounts;
  const roleAt = (i: number): Entry => ({
    address: staticKeys[i],
    signer: i < header.numRequiredSignatures,
    writable:
      i < writableSigners ||
      (i >= header.numRequiredSignatures && i < firstReadonly),
    was: i,
  });

  const rest: Entry[] = [];
  const namedAsAccount = instructions.some((instruction) =>
    instruction.accountIndexes.includes(0),
  );
  const runAsProgram = instructions.some(
    (instruction) => instruction.programIdIndex === 0,
  );
  if (namedAsAccount) rest.push(roleAt(0));
  else if (runAsProgram) {
    rest.push({ ...roleAt(0), signer: false, writable: false });
  }
  for (let i = 1; i < count; i += 1) {
    if (staticKeys[i] !== user) rest.push(roleAt(i));
  }
  const was = staticKeys.indexOf(user);
  const payer: Entry = {
    address: user,
    signer: true,
    writable: true,
    was: was > 0 ? was : null,
  };
  // Array.prototype.sort is stable, so each role keeps the order it had.
  rest.sort((a, b) => group(a) - group(b));
  const entries = [payer, ...rest];

  const moved = new Map<number, number>();
  entries.forEach((entry, i) => {
    if (entry.was !== null) moved.set(entry.was, i);
  });
  const shift = entries.length - count;
  const renumber = (index: number): number | null => {
    if (!Number.isInteger(index) || index < 0) return null;
    if (index >= count) return index + shift;
    return moved.get(index) ?? null;
  };

  const lookedUp = message.lookups.reduce(
    (sum, lookup) =>
      sum + lookup.writableIndexes.length + lookup.readonlyIndexes.length,
    0,
  );
  if (entries.length + lookedUp > MAX_ACCOUNT_KEYS) {
    return { ok: false, problem: "too-many-keys" };
  }
  const signers = entries.filter((entry) => entry.signer);
  if (signers.length > MAX_SIGNERS) return { ok: false, problem: "bad-header" };
  const rebuiltInstructions = [];
  for (const instruction of instructions) {
    const programIdIndex = renumber(instruction.programIdIndex);
    if (programIdIndex === null) {
      return { ok: false, problem: "bad-program-index" };
    }
    const accountIndexes: number[] = [];
    for (const index of instruction.accountIndexes) {
      const mapped = renumber(index);
      if (mapped === null) {
        return { ok: false, problem: "bad-account-index" };
      }
      accountIndexes.push(mapped);
    }
    rebuiltInstructions.push({
      programIdIndex,
      accountIndexes,
      data: instruction.data,
    });
  }
  let bytes: Uint8Array;
  try {
    bytes = encodeTransaction(
      signers.map(() => new Uint8Array(64)),
      {
        ...message,
        header: {
          numRequiredSignatures: signers.length,
          numReadonlySignedAccounts: signers.filter((entry) => !entry.writable)
            .length,
          numReadonlyUnsignedAccounts: entries.filter(
            (entry) => !entry.signer && !entry.writable,
          ).length,
        },
        staticKeys: entries.map((entry) => entry.address),
        instructions: rebuiltInstructions,
      },
    );
  } catch {
    return { ok: false, problem: "bad-header" };
  }
  return { ok: true, bytes };
}
