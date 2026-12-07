/**
 * Sweep a burner wallet's funds back to an address you control.
 *
 *   node scripts/recover-burner.js --to 0xYourAddress [--wallet 0xOwnerAddress]
 *   node scripts/recover-burner.js --to 0x... --burner 0xBurnerAddress
 *   node scripts/recover-burner.js --to 0x... --all
 *
 * This is the recovery path. Burner keys are stored AES-256-GCM encrypted under
 * BURNER_WRAPPING_KEY, which lives in the backend's environment — so the
 * server can always sign as a burner even when the browser-side recovery blob
 * is a placeholder (as it is for test fixtures). That is what makes funds
 * recoverable rather than stranded.
 *
 * It only *sends out*. It reads nothing secret into the logs and never prints
 * the decrypted key.
 */
import 'dotenv/config';
import { createPublicClient, createWalletClient, formatEther, formatUnits, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { prisma } from '../src/db/client.js';
import { decryptFromServer, burnerCryptoReady } from '../src/lib/burnerCrypto.js';

const TOKEN = '0x456569838f1d43009A91ebA4263147Afd7233483';
const RPC = process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info';

const TOKEN_ABI = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view',
    inputs: [{ name: '', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable',
    inputs: [{ name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }],
    outputs: [{ name: '', type: 'bool' }] },
];

function parseArgs(argv) {
  const out = { to: null, wallet: null, burner: null, all: false, dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--to') out.to = argv[++i];
    else if (a === '--wallet') out.wallet = argv[++i];
    else if (a === '--burner') out.burner = argv[++i];
    else if (a === '--all') out.all = true;
    else if (a === '--dry-run') out.dryRun = true;
  }
  return out;
}

async function sweep(burner, destination, dryRun) {
  const row = await prisma.burnerWallet.findUnique({
    where: { burnerAddress: burner.toLowerCase() },
  });
  if (!row) throw new Error(`no burner registered at ${burner}`);

  if (!row.encryptedKeyServer) {
    throw new Error(
      `the server signing copy for ${burner} has been deleted (automation disabled). ` +
        `Without it the server cannot sign. Use the dashboard recovery path if you ` +
        `have the password, or the original key.`
    );
  }

  // Decrypted only to build the signer, and never written anywhere.
  const raw = decryptFromServer(row.encryptedKeyServer);
  const account = privateKeyToAccount(raw.startsWith('0x') ? raw : `0x${raw}`);
  if (account.address.toLowerCase() !== burner.toLowerCase()) {
    throw new Error('stored key does not match the burner address — refusing to sign');
  }

  const pub = createPublicClient({ transport: http(RPC) });
  const wallet = createWalletClient({ account, chain: { id: 44005 }, transport: http(RPC) });

  const tUSD8 = await pub.readContract({
    address: TOKEN, abi: TOKEN_ABI, functionName: 'balanceOf', args: [account.address],
  });
  const tQDAY = await pub.getBalance({ address: account.address });

  console.log(`\nburner ${account.address}`);
  console.log(`  holds ${formatUnits(tUSD8, 6)} tUSD8 and ${formatEther(tQDAY)} tQDAY`);

  if (tUSD8 === 0n && tQDAY === 0n) {
    console.log('  nothing to sweep');
    return { swept: false };
  }

  if (dryRun) {
    console.log('  dry run — nothing sent');
    return { swept: false, wouldSend: { tUSD8: formatUnits(tUSD8, 6), tQDAY: formatEther(tQDAY) } };
  }

  const results = {};

  if (tUSD8 > 0n) {
    const hash = await wallet.writeContract({
      address: TOKEN, abi: TOKEN_ABI, functionName: 'transfer', args: [destination, tUSD8],
    });
    await pub.waitForTransactionReceipt({ hash });
    results.tUSD8 = { amount: formatUnits(tUSD8, 6), hash };
    console.log(`  sent ${formatUnits(tUSD8, 6)} tUSD8 → ${destination}`);
    console.log(`    ${hash}`);
  }

  // Gas last. A plain transfer cannot send its own gas cost as well, so the
  // amount is whatever the balance is minus what this very transaction needs.
  // Sweeping the full balance and failing leaves the dust behind for no reason.
  const after = await pub.getBalance({ address: account.address });
  if (after > 0n) {
    // viem has no getFeeData (that is an ethersism) — estimateFeesPerGas is
    // the equivalent, and Aevum runs about 1 gwei.
    let gasPrice = 1_000_000_000n;
    try {
      const est = await pub.estimateFeesPerGas();
      if (est?.maxFeePerGas) gasPrice = est.maxFeePerGas;
      else if (est?.gasPrice) gasPrice = est.gasPrice;
    } catch { /* fall back to the 1 gwei default */ }

    const reserve = 21_000n * gasPrice * 2n; // headroom over the 21k estimate

    if (after > reserve) {
      const value = after - reserve;
      try {
        const hash = await wallet.sendTransaction({ to: destination, value, gasPrice });
        await pub.waitForTransactionReceipt({ hash });
        results.tQDAY = { amount: formatEther(value), hash };
        console.log(`  sent ${formatEther(value)} tQDAY → ${destination}`);
        console.log(`    ${hash}`);
        console.log(`    (${formatEther(reserve)} kept back for gas — too small to move)`);
      } catch (e) {
        console.log(`  could not sweep gas: ${e.shortMessage || e.message}`);
      }
    } else {
      console.log(`  ${formatEther(after)} tQDAY is below the cost of moving it — left in place`);
    }
  }

  return { swept: true, results };
}

async function main() {
  const args = parseArgs(process.argv);

  if (!args.to || !/^0x[a-fA-F0-9]{40}$/.test(args.to)) {
    console.error('usage: node scripts/recover-burner.js --to 0xYourAddress [--wallet 0xOwner|--burner 0xBurner|--all]');
    process.exit(1);
  }
  if (!burnerCryptoReady()) {
    console.error('BURNER_WRAPPING_KEY is not configured — cannot decrypt any signing key.');
    process.exit(1);
  }

  const where = args.burner
    ? { burnerAddress: args.burner.toLowerCase() }
    : args.wallet
    ? { wallet: args.wallet.toLowerCase() }
    : args.all
    ? {}
    : null;

  if (!where) {
    console.error('specify --wallet, --burner, or --all');
    process.exit(1);
  }

  const rows = await prisma.burnerWallet.findMany({ where });
  if (!rows.length) {
    console.log('no matching burner wallets');
    return;
  }

  console.log(`sweeping ${rows.length} burner(s) → ${args.to}`);

  for (const row of rows) {
    try {
      await sweep(row.burnerAddress, args.to, args.dryRun);
    } catch (e) {
      console.error(`  failed for ${row.burnerAddress}: ${e.message}`);
    }
  }

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
