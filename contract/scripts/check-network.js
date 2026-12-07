/**
 * Preflight for Aevum. Run this before deploying — it is read-only and costs
 * nothing, and it catches every mistake that would otherwise burn gas or
 * produce a contract bound to the wrong token.
 *
 *   npm run verify:chain
 */
const hre = require("hardhat");
const { ethers } = hre;

const EXPECTED = {
  chainId: 44005n,
  tusd8: "0x456569838f1d43009A91ebA4263147Afd7233483",
  decimals: 6n,
  name: "tUSD8",
  version: "2",
  // Verified on chain 44005 on 2026-11-30.
  domainSeparator: "0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022",
};

const ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function version() view returns (string)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function balanceOf(address) view returns (uint256)",
  "function paused() view returns (bool)",
];

let failures = 0;
function check(label, actual, expected) {
  const ok = String(actual).toLowerCase() === String(expected).toLowerCase();
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label.padEnd(22)} ${actual}${ok ? "" : `   expected ${expected}`}`);
}

async function main() {
  const net = await ethers.provider.getNetwork();
  console.log("\nNetwork");
  check("chainId", net.chainId, EXPECTED.chainId);

  const block = await ethers.provider.getBlockNumber();
  const gasPrice = (await ethers.provider.getFeeData()).gasPrice;
  console.log(`  ok    ${"head block".padEnd(22)} ${block.toLocaleString()}`);
  console.log(`  ok    ${"gas price".padEnd(22)} ${ethers.formatUnits(gasPrice, "gwei")} gwei`);

  console.log("\ntUSD8");
  const token = new ethers.Contract(EXPECTED.tusd8, ABI, ethers.provider);
  check("name", await token.name(), EXPECTED.name);
  check("symbol", await token.symbol(), EXPECTED.name);
  check("decimals", await token.decimals(), EXPECTED.decimals);
  check("version", await token.version(), EXPECTED.version);
  check("DOMAIN_SEPARATOR", await token.DOMAIN_SEPARATOR(), EXPECTED.domainSeparator);

  try {
    const paused = await token.paused();
    check("paused", paused, false);
  } catch {
    console.log("  --    paused                 not exposed");
  }

  console.log("\nDeployer");
  const signers = await ethers.getSigners();
  if (!signers.length) {
    failures++;
    console.log("  FAIL  no account — set DEPLOYER_KEY in contracts/.env");
  } else {
    const me = signers[0];
    const gas = await ethers.provider.getBalance(me.address);
    const bal = await token.balanceOf(me.address);
    console.log(`  ok    ${"address".padEnd(22)} ${me.address}`);
    console.log(`  ${gas > 0n ? "ok  " : "FAIL"}  ${"tQDAY (gas)".padEnd(22)} ${ethers.formatEther(gas)}`);
    console.log(`  ok    ${"tUSD8".padEnd(22)} ${ethers.formatUnits(bal, 6)}`);
    if (gas === 0n) failures++;

    // A deploy is roughly 3M gas; at 1 gwei that is ~0.003 tQDAY.
    const estimate = 3_000_000n * gasPrice;
    console.log(`\n  deploy costs roughly ${ethers.formatEther(estimate)} tQDAY at the current gas price`);
    if (gas > 0n) {
      console.log(`  that is about ${(gas / estimate).toString()} deploys' worth of headroom`);
    }
  }

  console.log(
    failures ? `\n${failures} check(s) failed — do not deploy.\n` : "\nAll checks passed.\n"
  );
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
