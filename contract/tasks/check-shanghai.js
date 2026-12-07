const { task } = require("hardhat/config");

/**
 * Fails the build if any compiled artifact contains a Cancun-only opcode.
 *
 * Aevum runs Shanghai. Local Hardhat runs Cancun, and solc >= 0.8.24 targets
 * Cancun unless told otherwise, so this class of bug is invisible until the
 * transaction reverts on the real chain. This task closes that gap.
 *
 * The scan is a real opcode walker, not a byte search: PUSH1..PUSH32 carry
 * inline operands that routinely contain 0x5c/0x5d/0x5e by coincidence, so a
 * naive indexOf would fire constantly. We also strip the trailing CBOR
 * metadata blob, which is data rather than code.
 */
const CANCUN_OPCODES = {
  0x49: "BLOBHASH",
  0x4a: "BLOBBASEFEE",
  0x5c: "TLOAD",
  0x5d: "TSTORE",
  0x5e: "MCOPY",
};

function stripMetadata(hex) {
  // Solidity appends CBOR metadata plus a 2-byte big-endian length.
  if (hex.length < 4) return hex;
  const len = parseInt(hex.slice(-4), 16);
  const total = (len + 2) * 2;
  if (!Number.isFinite(len) || total >= hex.length) return hex;
  return hex.slice(0, hex.length - total);
}

function scan(bytecodeHex) {
  const hex = stripMetadata(bytecodeHex.replace(/^0x/, ""));
  const code = Buffer.from(hex, "hex");
  const found = [];

  for (let pc = 0; pc < code.length; pc++) {
    const op = code[pc];

    // PUSH1 (0x60) .. PUSH32 (0x7f) — skip the inline operand.
    if (op >= 0x60 && op <= 0x7f) {
      pc += op - 0x5f;
      continue;
    }
    if (CANCUN_OPCODES[op]) {
      found.push({ pc, op, name: CANCUN_OPCODES[op] });
    }
  }
  return found;
}

task("check:shanghai", "Assert no Cancun opcodes in compiled output").setAction(
  async (_args, hre) => {
    const names = await hre.artifacts.getAllFullyQualifiedNames();
    let failures = 0;
    let checked = 0;

    for (const name of names) {
      // Only our own sources; skip node_modules dependencies.
      if (!name.startsWith("contracts/")) continue;

      const art = await hre.artifacts.readArtifact(name);
      for (const [label, code] of [
        ["creation", art.bytecode],
        ["runtime", art.deployedBytecode],
      ]) {
        if (!code || code === "0x") continue;
        checked++;
        const hits = scan(code);
        if (hits.length) {
          failures++;
          const summary = [...new Set(hits.map((h) => h.name))].join(", ");
          console.error(
            `  FAIL  ${name} (${label}) — ${hits.length} Cancun opcode(s): ${summary}`
          );
        }
      }
    }

    if (failures) {
      console.error(
        `\nCancun opcodes present. Aevum (chain 44005) runs Shanghai and will ` +
          `reject or misexecute this bytecode.\nSet evmVersion: "shanghai" in ` +
          `hardhat.config.js and recompile.\n`
      );
      process.exitCode = 1;
      throw new Error("Shanghai check failed");
    }

    console.log(`  Shanghai check passed — ${checked} bytecode object(s) clean.`);
  }
);

module.exports = { scan, stripMetadata, CANCUN_OPCODES };
