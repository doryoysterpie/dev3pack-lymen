// E-06 done test in an in-process SVM (litesvm 0.8.0). These tests show what the real
// Token-2022 program does when it runs inside litesvm's in-process SVM, using the Token-2022 and
// associated token programs that ship inside the litesvm package. They do not show devnet
// behaviour; src/devnet/pass-mint.check.ts runs the same steps against devnet.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnCheckedInstruction,
  createTransferCheckedInstruction,
  ExtensionType,
  getExtensionData,
  getMetadataPointerState,
  getNonTransferable,
  getPermanentDelegate,
  TOKEN_2022_PROGRAM_ID,
  unpackAccount,
  unpackMint,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";

import {
  buildPassMintTransaction,
  buildRevokeTransaction,
  DEVNET_GENESIS_HASH,
  mintPass,
  passAccountLen,
  passMintState,
  passTokenAccount,
} from "./pass-mint.ts";
import {
  multipleAccountsResult,
  withDevnetStub,
  type RpcAnswer,
} from "./rpc-stub.ts";
import { svmRpc } from "./rpc-svm.ts";

const DETAILS = {
  station: "st-front",
  session: "build-window",
  checkedInAt: 1_795_811_665,
};

function setup() {
  const svm = new LiteSVM();
  const organizer = Keypair.generate();
  const mint = Keypair.generate();
  const holder = Keypair.generate();
  svm.airdrop(organizer.publicKey, 10_000_000_000n);
  const lamports = Number(
    svm.minimumBalanceForRentExemption(BigInt(passAccountLen(DETAILS))),
  );
  const tx = buildPassMintTransaction({
    organizer: organizer.publicKey,
    mint: mint.publicKey,
    holder: holder.publicKey,
    details: DETAILS,
    lamports,
  });
  tx.recentBlockhash = svm.latestBlockhash();
  tx.sign(organizer, mint);
  const result = svm.sendTransaction(tx);
  assert.ok(
    !(result instanceof FailedTransactionMetadata),
    `pass mint failed: ${String(result)}`,
  );
  return { svm, organizer, mint: mint.publicKey, mintKey: mint, holder };
}

function send(
  svm: LiteSVM,
  payer: Keypair,
  signers: Keypair[],
  ...ix: TransactionInstruction[]
) {
  const tx = new Transaction().add(...ix);
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = svm.latestBlockhash();
  tx.sign(payer, ...signers);
  return svm.sendTransaction(tx);
}

function mintState(svm: LiteSVM, mint: PublicKey) {
  const info = svm.getAccount(mint);
  assert.ok(info !== null);
  return {
    dataLength: info.data.length,
    mint: unpackMint(
      mint,
      { ...info, data: Buffer.from(info.data) },
      TOKEN_2022_PROGRAM_ID,
    ),
  };
}

function balance(svm: LiteSVM, mint: PublicKey, holder: PublicKey): bigint {
  const address = passTokenAccount(mint, holder);
  const info = svm.getAccount(address);
  assert.ok(info !== null);
  return unpackAccount(
    address,
    { ...info, data: Buffer.from(info.data) },
    TOKEN_2022_PROGRAM_ID,
  ).amount;
}

/** Reads a TokenMetadata value by its Borsh layout, independently of the code that sized it. */
function readMetadata(data: Buffer) {
  let at = 0;
  const key = () => {
    const k = data.subarray(at, at + 32);
    at += 32;
    return k;
  };
  const str = () => {
    const n = data.readUInt32LE(at);
    const s = data.subarray(at + 4, at + 4 + n).toString("utf8");
    at += 4 + n;
    return s;
  };
  const updateAuthority = key();
  const mint = key();
  const name = str();
  const symbol = str();
  const uri = str();
  const count = data.readUInt32LE(at);
  at += 4;
  const fields: [string, string][] = [];
  for (let i = 0; i < count; i++) fields.push([str(), str()]);
  assert.equal(at, data.length, "the metadata has no bytes beyond its fields");
  return { updateAuthority, mint, name, symbol, uri, fields };
}

test("in-process SVM: a minted pass has the owed extensions, metadata and a supply of one", () => {
  const { svm, organizer, mint, holder } = setup();
  const { dataLength, mint: m } = mintState(svm, mint);
  assert.equal(
    svm.getAccount(mint)?.owner.toBase58(),
    TOKEN_2022_PROGRAM_ID.toBase58(),
  );
  assert.equal(dataLength, passAccountLen(DETAILS));
  assert.equal(dataLength, 473);
  assert.equal(m.decimals, 0);
  assert.equal(m.supply, 1n);
  assert.equal(m.mintAuthority?.toBase58(), organizer.publicKey.toBase58());
  assert.equal(m.freezeAuthority, null);
  assert.notEqual(getNonTransferable(m), null);
  assert.equal(
    getPermanentDelegate(m)?.delegate.toBase58(),
    organizer.publicKey.toBase58(),
  );
  const pointer = getMetadataPointerState(m);
  assert.equal(pointer?.authority?.toBase58(), organizer.publicKey.toBase58());
  assert.equal(pointer?.metadataAddress?.toBase58(), mint.toBase58());

  const raw = getExtensionData(ExtensionType.TokenMetadata, m.tlvData);
  assert.ok(raw !== null);
  const metadata = readMetadata(Buffer.from(raw));
  assert.deepEqual(metadata.updateAuthority, organizer.publicKey.toBuffer());
  assert.deepEqual(metadata.mint, mint.toBuffer());
  assert.equal(metadata.name, "limen check-in pass");
  assert.equal(metadata.symbol, "LIMEN");
  assert.equal(metadata.uri, "");
  assert.deepEqual(metadata.fields, [
    ["station", "st-front"],
    ["session", "build-window"],
    ["checked_in_at", "2026-11-27T20:34:25Z"],
  ]);
  assert.equal(balance(svm, mint, holder.publicKey), 1n);
});

test("done test, in-process SVM: a transfer attempt fails with Token-2022 error 37 and the holder keeps the pass", () => {
  const { svm, organizer, mint, holder } = setup();
  const other = Keypair.generate().publicKey;
  const otherAccount = passTokenAccount(mint, other);
  const opened = send(
    svm,
    organizer,
    [],
    createAssociatedTokenAccountIdempotentInstruction(
      organizer.publicKey,
      otherAccount,
      other,
      mint,
      TOKEN_2022_PROGRAM_ID,
    ),
  );
  assert.ok(!(opened instanceof FailedTransactionMetadata));

  const result = send(
    svm,
    organizer,
    [holder],
    createTransferCheckedInstruction(
      passTokenAccount(mint, holder.publicKey),
      mint,
      otherAccount,
      holder.publicKey,
      1,
      0,
      [],
      TOKEN_2022_PROGRAM_ID,
    ),
  );
  assert.ok(
    result instanceof FailedTransactionMetadata,
    "the transfer must fail",
  );
  assert.equal(
    result.err().toString(),
    "TransactionErrorInstructionError { index: 0, error: InstructionErrorCustom { code: 37 } }",
  );
  assert.ok(
    result
      .meta()
      .logs()
      .includes("Program log: Transfer is disabled for this mint"),
  );
  assert.equal(balance(svm, mint, holder.publicKey), 1n);
  assert.equal(balance(svm, mint, other), 0n);
});

test("done test, in-process SVM: the organizer burns the pass as permanent delegate", () => {
  const { svm, organizer, mint, holder } = setup();
  const tx = buildRevokeTransaction({
    organizer: organizer.publicKey,
    mint,
    holder: holder.publicKey,
  });
  tx.recentBlockhash = svm.latestBlockhash();
  tx.sign(organizer);
  const result = svm.sendTransaction(tx);
  assert.ok(
    !(result instanceof FailedTransactionMetadata),
    `delegate burn failed: ${String(result)}`,
  );
  assert.equal(balance(svm, mint, holder.publicKey), 0n);
  assert.equal(mintState(svm, mint).mint.supply, 0n);
});

test("in-process SVM: a key that is not the permanent delegate cannot burn the pass", () => {
  const { svm, organizer, mint, holder } = setup();
  const stranger = Keypair.generate();
  const result = send(
    svm,
    organizer,
    [stranger],
    createBurnCheckedInstruction(
      passTokenAccount(mint, holder.publicKey),
      mint,
      stranger.publicKey,
      1,
      0,
      [],
      TOKEN_2022_PROGRAM_ID,
    ),
  );
  assert.ok(
    result instanceof FailedTransactionMetadata,
    "a stranger's burn must fail",
  );
  assert.equal(balance(svm, mint, holder.publicKey), 1n);
});

/**
 * Devnet's JSON-RPC answered from litesvm (rpc-stub.ts): devnet's genesis hash, and each account
 * as litesvm holds it. The helpers reach it only through their one connection.
 */
const svmAnswer =
  (svm: LiteSVM): RpcAnswer =>
  (method, params) => {
    if (method === "getGenesisHash") return DEVNET_GENESIS_HASH;
    if (method !== "getMultipleAccounts")
      throw new Error(`unexpected method ${method}`);
    const keys = params[0] as readonly unknown[];
    return multipleAccountsResult(
      keys.map((key) => {
        const info = svm.getAccount(new PublicKey(String(key)));
        return info === null
          ? null
          : { owner: info.owner.toBase58(), data: info.data };
      }),
    );
  };

test("in-process SVM: passMintState reads a pass in one getMultipleAccounts call as absent, minted to its holder, unheld when the holder account is missing, or revoked once burned", async () => {
  const { svm, organizer, mint, holder } = setup();
  await withDevnetStub(svmAnswer(svm), async () => {
    assert.equal(
      await passMintState(Keypair.generate().publicKey, holder.publicKey),
      "absent",
    );
    assert.equal(await passMintState(mint, holder.publicKey), "minted");
    assert.equal(
      await passMintState(mint, Keypair.generate().publicKey),
      "unheld",
    );
    // Burned by the organizer as permanent delegate: the mint has supply 0 and the holder's token
    // account is present with amount 0, so the one read establishes revoked.
    const burned = send(
      svm,
      organizer,
      [],
      ...buildRevokeTransaction({
        organizer: organizer.publicKey,
        mint,
        holder: holder.publicKey,
      }).instructions,
    );
    assert.ok(!(burned instanceof FailedTransactionMetadata));
    assert.notEqual(svm.getAccount(mint), null);
    assert.equal(await passMintState(mint, holder.publicKey), "revoked");
  });
});

test("in-process SVM: a second mint at the same mint keypair fails at createAccount, and the holder keeps one pass", () => {
  const { svm, organizer, mint, mintKey, holder } = setup();
  // A fresh blockhash, so the retry is a new transaction and not refused as a duplicate.
  svm.expireBlockhash();
  const again = buildPassMintTransaction({
    organizer: organizer.publicKey,
    mint,
    holder: holder.publicKey,
    details: DETAILS,
    lamports: Number(
      svm.minimumBalanceForRentExemption(BigInt(passAccountLen(DETAILS))),
    ),
  });
  again.recentBlockhash = svm.latestBlockhash();
  again.sign(organizer, mintKey);
  const result = svm.sendTransaction(again);
  assert.ok(result instanceof FailedTransactionMetadata);
  assert.ok(
    result
      .meta()
      .logs()
      .some((line) => /already in use/.test(line)),
    "the System Program refuses the second createAccount",
  );
  assert.equal(mintState(svm, mint).mint.supply, 1n);
  assert.equal(balance(svm, mint, holder.publicKey), 1n);
});

/** A chain with a funded organizer and no pass yet, and the keypair a pass would be minted at. */
function emptyChain() {
  const svm = new LiteSVM();
  const organizer = Keypair.generate();
  svm.airdrop(organizer.publicKey, 10_000_000_000n);
  return {
    svm,
    organizer,
    mintKey: Keypair.generate(),
    holder: Keypair.generate(),
  };
}

test("in-process SVM: a stranger's transfer to a pass's mint address leaves it absent, and mintPass still mints the pass there", async () => {
  const { svm, organizer, mintKey, holder } = emptyChain();
  // Anyone can send SOL to an address: that makes a System-owned account there, with no data.
  const stranger = Keypair.generate();
  svm.airdrop(stranger.publicKey, 10_000_000_000n);
  const gift = send(
    svm,
    stranger,
    [],
    SystemProgram.transfer({
      fromPubkey: stranger.publicKey,
      toPubkey: mintKey.publicKey,
      lamports: 1_000_000,
    }),
  );
  assert.ok(!(gift instanceof FailedTransactionMetadata));
  const funded = svm.getAccount(mintKey.publicKey);
  assert.ok(funded !== null);
  assert.equal(funded.owner.toBase58(), SystemProgram.programId.toBase58());
  assert.equal(funded.data.length, 0);
  await withDevnetStub(svmRpc(svm), async () => {
    assert.equal(
      await passMintState(mintKey.publicKey, holder.publicKey),
      "absent",
    );
    await mintPass(organizer, holder.publicKey, DETAILS, mintKey);
    assert.equal(
      await passMintState(mintKey.publicKey, holder.publicKey),
      "minted",
    );
  });
  assert.equal(balance(svm, mintKey.publicKey, holder.publicKey), 1n);
  assert.equal(mintState(svm, mintKey.publicKey).mint.supply, 1n);
});

test("in-process SVM: an account at the mint address that is no initialized Token-2022 mint is occupied, and mintPass refuses it", async () => {
  for (const owner of [
    "another program",
    "Token-2022, uninitialized",
  ] as const) {
    const { svm, organizer, mintKey, holder } = emptyChain();
    // Only the keypair's holder could make these, as with a leaked key.
    const made = send(
      svm,
      organizer,
      [mintKey],
      SystemProgram.createAccount({
        fromPubkey: organizer.publicKey,
        newAccountPubkey: mintKey.publicKey,
        space: 82,
        lamports: Number(svm.minimumBalanceForRentExemption(82n)),
        programId:
          owner === "another program"
            ? Keypair.generate().publicKey
            : TOKEN_2022_PROGRAM_ID,
      }),
    );
    assert.ok(!(made instanceof FailedTransactionMetadata), owner);
    await withDevnetStub(svmRpc(svm), async () => {
      assert.equal(
        await passMintState(mintKey.publicKey, holder.publicKey),
        "occupied",
        owner,
      );
      await assert.rejects(
        mintPass(organizer, holder.publicKey, DETAILS, mintKey),
        (err: Error) => {
          assert.equal(err.name, "MintAddressOccupiedError");
          assert.doesNotMatch(err.message, /did not make|foreign/i);
          return true;
        },
      );
    });
  }

  // A losing concurrent mint whose getAccountInfo runs after the winner's pass landed hits the
  // same check on the winner's initialized Token-2022 mint, so the error must not call it foreign.
  const { svm, organizer, mintKey, holder } = setup();
  await withDevnetStub(svmRpc(svm), async () => {
    await assert.rejects(
      mintPass(organizer, holder.publicKey, DETAILS, mintKey),
      {
        name: "MintAddressOccupiedError",
        message: `mint address occupied: ${mintKey.publicKey.toBase58()} already holds an account`,
      },
    );
  });
});
