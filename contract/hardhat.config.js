require("dotenv").config();
require("@nomicfoundation/hardhat-toolbox");
require("./tasks/check-shanghai");

const rawKey   = (process.env.DEPLOYER_KEY || "").trim();
const cleanKey = rawKey ? `0x${rawKey.replace(/^0x/i, "")}` : "";

/**
 * QDay Aevum testnet.
 *
 * evmVersion MUST be "shanghai". Aevum does not implement the Cancun opcodes
 * (MCOPY / TSTORE / TLOAD / blobhash). Local Hardhat *does* run Cancun, and
 * solc 0.8.24+ emits Cancun bytecode by default — so Cancun bytecode passes
 * every local test and then fails on-chain. `npm run check:shanghai` scans the
 * compiled artifacts for those opcodes and is wired into `npm test`.
 */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
      evmVersion: "shanghai",
    },
  },

  networks: {
    hardhat: {
      hardfork: "shanghai",
      chainId: 31337,
    },
    aevum: {
      url: process.env.AEVUM_RPC_URL || "https://rpc-test.qday.info",
      accounts: cleanKey ? [cleanKey] : [],
      chainId: 44005,
      // Aevum is post-London: blocks carry baseFeePerGas (~7 wei) and live
      // traffic is type-2. We still deploy with explicit legacy pricing because
      // it is deterministic and unambiguously valid here, and 1 gwei sits well
      // above base fee. The frontend does NOT force legacy — wallets send
      // type-2, which is what the chain actually processes.
      type: 0,
      gasPrice: 1_000_000_000,
    },
  },

  mocha: { timeout: 120_000 },
};
