/**
 * Deploy InvoiceRouter to QDay Aevum testnet.
 *
 *   npm run verify:chain     # read-only preflight — run this first
 *   npm run deploy:aevum
 *
 * Writes deployments/<chainId>.json with the address and deployment block,
 * then pushes ABIs + addresses into frontend/src/contracts so the UI picks up
 * the new deployment without anyone copying files by hand. The backend indexer
 * reads deployBlock to know where to start scanning, so that file is not
 * optional.
 */
const hre = require("hardhat");
const { ethers } = hre;
const fs = require("fs");
const path = require("path");
const { exportToFrontend } = require("./export-abi");

const TUSD8 = {
  44005: "0x456569838f1d43009A91ebA4263147Afd7233483",
};

async function main() {
  const net = await ethers.provider.getNetwork();
  const chainId = Number(net.chainId);

  const token = TUSD8[chainId];
  if (!token) {
    throw new Error(
      `No tUSD8 address known for chain ${chainId}. ` +
        `This script targets Aevum (44005); use the local test suite for other chains.`
    );
  }

  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No signer — set DEPLOYER_KEY in contracts/.env");

  const gas = await ethers.provider.getBalance(deployer.address);
  if (gas === 0n) throw new Error(`Deployer ${deployer.address} holds no tQDAY for gas`);

  // Guard against deploying a router bound to something that is not the token.
  const code = await ethers.provider.getCode(token);
  if (code === "0x") throw new Error(`No contract deployed at tUSD8 address ${token}`);

  console.log(`\nchain      ${chainId}`);
  console.log(`deployer   ${deployer.address}`);
  console.log(`gas        ${ethers.formatEther(gas)} tQDAY`);
  console.log(`tUSD8      ${token}`);

  const Router = await ethers.getContractFactory("InvoiceRouter");
  const router = await Router.deploy(token);
  console.log(`\ndeploy tx  ${router.deploymentTransaction().hash}`);

  await router.waitForDeployment();
  const address = await router.getAddress();
  const receipt = await router.deploymentTransaction().wait();

  console.log(`router     ${address}`);
  console.log(`block      ${receipt.blockNumber}`);
  console.log(`gas used   ${receipt.gasUsed.toLocaleString()}`);

  // Sanity-check the deployed contract really points at tUSD8.
  const bound = await router.token();
  if (bound.toLowerCase() !== token.toLowerCase()) {
    throw new Error(`Deployed router is bound to ${bound}, expected ${token}`);
  }

  const out = {
    chainId,
    network: chainId === 44005 ? "aevum-testnet" : hre.network.name,
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    tUSD8: token,
    InvoiceRouter: address,
    deployBlock: receipt.blockNumber,
    deployTx: router.deploymentTransaction().hash,
    explorer: `https://explorer-test.qday.info/address/${address}`,
  };

  const dir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${chainId}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");

  console.log(`\nwrote      deployments/${chainId}.json`);
  console.log(`explorer   ${out.explorer}`);

  // Push ABIs + the new address straight into the frontend.
  exportToFrontend(hre, out);

  console.log(
    `The explorer's source verifier is not working yet — publish this address ` +
      `with the exact commit hash in the README instead.\n`
  );
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
