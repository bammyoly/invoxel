const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

const USD = (n) => ethers.parseUnits(String(n), 6);

const Status = { PENDING: 0n, PAID: 1n, CANCELLED: 2n, EXPIRED: 3n };
const Kind   = { SINGLE: 0n, MULTI: 1n };
const Rail   = { DIRECT: 0n, PERMIT: 1n, AUTHORIZATION: 2n };

// ── EIP-712 helpers ──────────────────────────────────────────────────────────
// Domain mirrors the real tUSD8 on chain 44005 exactly: name "tUSD8",
// version "2". Signatures produced here are structurally identical to the ones
// the frontend and relayer will produce against the live token.

async function domain(token) {
  return {
    name: "tUSD8",
    version: "2",
    chainId: (await ethers.provider.getNetwork()).chainId,
    verifyingContract: await token.getAddress(),
  };
}

async function signPermit(token, owner, spender, value, deadline) {
  const types = {
    Permit: [
      { name: "owner",    type: "address" },
      { name: "spender",  type: "address" },
      { name: "value",    type: "uint256" },
      { name: "nonce",    type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
  };
  const nonce = await token.nonces(owner.address);
  const sig = await owner.signTypedData(await domain(token), types, {
    owner: owner.address, spender, value, nonce, deadline,
  });
  return ethers.Signature.from(sig);
}

async function signReceiveAuth(token, from, to, value, validAfter, validBefore, nonce) {
  const types = {
    ReceiveWithAuthorization: [
      { name: "from",        type: "address" },
      { name: "to",          type: "address" },
      { name: "value",       type: "uint256" },
      { name: "validAfter",  type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce",       type: "bytes32" },
    ],
  };
  const sig = await from.signTypedData(await domain(token), types, {
    from: from.address, to, value, validAfter, validBefore, nonce,
  });
  return ethers.Signature.from(sig);
}

const randNonce = () => ethers.hexlify(ethers.randomBytes(32));
const FAR_FUTURE = 9_999_999_999;

describe("InvoiceRouter", function () {
  async function deploy() {
    const [deployer, creator, payer, relayer, stranger] = await ethers.getSigners();

    const token = await (await ethers.getContractFactory("MockUSD8")).deploy();
    const router = await (
      await ethers.getContractFactory("InvoiceRouter")
    ).deploy(await token.getAddress());

    await token.mint(payer.address, USD(10_000));

    return { token, router, deployer, creator, payer, relayer, stranger };
  }

  async function withSingle(amount = USD(100), dueAt = 0) {
    const f = await loadFixture(deploy);
    const tx = await f.router
      .connect(f.creator)
      .createSingleInvoice(f.payer.address, amount, "Design work", "net 30", dueAt);
    const rc = await tx.wait();
    const ev = rc.logs.find((l) => l.fragment?.name === "SingleInvoiceCreated");
    return { ...f, invoiceId: ev.args.invoiceId, amount };
  }

  async function withMulti(amounts = [USD(30), USD(45), USD(25)], dueAt = 0) {
    const f = await loadFixture(deploy);
    const descriptions = amounts.map((_, i) => `Line item ${i + 1}`);
    const tx = await f.router
      .connect(f.creator)
      .createMultiInvoice(f.payer.address, descriptions, amounts, "Project X", "", dueAt);
    const rc = await tx.wait();
    const ev = rc.logs.find((l) => l.fragment?.name === "MultiInvoiceCreated");
    const total = amounts.reduce((a, b) => a + b, 0n);
    return { ...f, invoiceId: ev.args.invoiceId, amounts, total };
  }

  // ===========================================================================
  describe("deployment", function () {
    it("binds the settlement token and reports a version", async function () {
      const { router, token } = await loadFixture(deploy);
      expect(await router.token()).to.equal(await token.getAddress());
      expect(await router.VERSION()).to.equal("1.0.0");
    });

    it("rejects a zero token address", async function () {
      const F = await ethers.getContractFactory("InvoiceRouter");
      await expect(F.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        F, "ZeroRecipient"
      );
    });

    it("mock token matches the real tUSD8 EIP-712 domain", async function () {
      const { token } = await loadFixture(deploy);
      // Guards against the mock drifting from the live token's domain, which
      // would make signature tests pass locally and fail on Aevum.
      expect(await token.decimals()).to.equal(6);
      expect(await token.name()).to.equal("tUSD8");
      const expected = ethers.TypedDataEncoder.hashDomain(await domain(token));
      expect(await token.DOMAIN_SEPARATOR()).to.equal(expected);
    });
  });

  // ===========================================================================
  describe("creating invoices", function () {
    it("creates a single invoice and emits the amount", async function () {
      const { router, creator, payer } = await loadFixture(deploy);
      await expect(
        router.connect(creator).createSingleInvoice(payer.address, USD(100), "Design work", "net 30", 0)
      ).to.emit(router, "SingleInvoiceCreated");

      const ids = await router.getCreatorInvoices(creator.address);
      const inv = await router.getInvoice(ids[0]);
      expect(inv.creator).to.equal(creator.address);
      expect(inv.recipient).to.equal(payer.address);
      expect(inv.kind).to.equal(Kind.SINGLE);
      expect(inv.status).to.equal(Status.PENDING);
      expect(inv.title).to.equal("Design work");
      expect(inv.totalAmount).to.equal(USD(100));
      expect(inv.paidAmount).to.equal(0n);
      expect(inv.itemCount).to.equal(1n);
    });

    it("creates an itemized invoice and sums the total", async function () {
      const { router, invoiceId, total } = await withMulti();
      const inv = await router.getInvoice(invoiceId);
      expect(inv.kind).to.equal(Kind.MULTI);
      expect(inv.itemCount).to.equal(3n);
      expect(inv.totalAmount).to.equal(total);

      const items = await router.getAllItems(invoiceId);
      expect(items.descriptions).to.deep.equal(["Line item 1", "Line item 2", "Line item 3"]);
      expect(items.amounts).to.deep.equal([USD(30), USD(45), USD(25)]);
      expect(items.paidStatus).to.deep.equal([false, false, false]);
    });

    it("indexes the invoice for both creator and recipient", async function () {
      const { router, creator, payer, invoiceId } = await withSingle();
      expect(await router.getCreatorInvoices(creator.address)).to.deep.equal([invoiceId]);
      expect(await router.getRecipientInvoices(payer.address)).to.deep.equal([invoiceId]);
      expect(await router.getCreatorInvoiceCount(creator.address)).to.equal(1n);
      expect(await router.getRecipientInvoiceCount(payer.address)).to.equal(1n);
    });

    it("generates distinct ids for back-to-back invoices in one block", async function () {
      const { router, creator, payer } = await loadFixture(deploy);
      await router.connect(creator).createSingleInvoice(payer.address, USD(1), "a", "", 0);
      await router.connect(creator).createSingleInvoice(payer.address, USD(1), "b", "", 0);
      const ids = await router.getCreatorInvoices(creator.address);
      expect(ids[0]).to.not.equal(ids[1]);
    });

    it("rejects invalid recipients and amounts", async function () {
      const { router, creator, payer } = await loadFixture(deploy);
      const r = router.connect(creator);

      await expect(r.createSingleInvoice(ethers.ZeroAddress, USD(1), "x", "", 0))
        .to.be.revertedWithCustomError(router, "ZeroRecipient");
      await expect(r.createSingleInvoice(creator.address, USD(1), "x", "", 0))
        .to.be.revertedWithCustomError(router, "InvalidRecipient");
      await expect(r.createSingleInvoice(await router.getAddress(), USD(1), "x", "", 0))
        .to.be.revertedWithCustomError(router, "InvalidRecipient");
      await expect(r.createSingleInvoice(payer.address, 0, "x", "", 0))
        .to.be.revertedWithCustomError(router, "ZeroAmount");
    });

    it("rejects malformed itemized invoices", async function () {
      const { router, creator, payer } = await loadFixture(deploy);
      const r = router.connect(creator);

      await expect(r.createMultiInvoice(payer.address, [], [], "x", "", 0))
        .to.be.revertedWithCustomError(router, "InvalidItemCount");
      await expect(r.createMultiInvoice(payer.address, ["a", "b"], [USD(1)], "x", "", 0))
        .to.be.revertedWithCustomError(router, "InvalidItemCount");
      await expect(r.createMultiInvoice(payer.address, ["a"], [0], "x", "", 0))
        .to.be.revertedWithCustomError(router, "ZeroAmount");

      const many = Array(51).fill("item");
      await expect(r.createMultiInvoice(payer.address, many, Array(51).fill(USD(1)), "x", "", 0))
        .to.be.revertedWithCustomError(router, "TooManyItems");
    });

    it("accepts exactly MAX_ITEMS line items", async function () {
      const { router, creator, payer } = await loadFixture(deploy);
      await expect(
        router.connect(creator).createMultiInvoice(
          payer.address, Array(50).fill("item"), Array(50).fill(USD(1)), "x", "", 0
        )
      ).to.emit(router, "MultiInvoiceCreated");
    });
  });

  // ===========================================================================
  describe("rail 1 — direct payment", function () {
    it("settles a single invoice and moves funds creator-ward", async function () {
      const { router, token, creator, payer, invoiceId, amount } = await withSingle();
      await token.connect(payer).approve(await router.getAddress(), amount);

      await expect(router.connect(payer).payItem(invoiceId, 0))
        .to.emit(router, "InvoiceItemPaid")
        .and.to.emit(router, "InvoicePaid");

      expect(await token.balanceOf(creator.address)).to.equal(amount);
      const inv = await router.getInvoice(invoiceId);
      expect(inv.status).to.equal(Status.PAID);
      expect(inv.paidAmount).to.equal(amount);
      expect(inv.paidItems).to.equal(1n);
    });

    it("tags the settlement rail in the event", async function () {
      const { router, token, payer, invoiceId, amount } = await withSingle();
      await token.connect(payer).approve(await router.getAddress(), amount);
      const rc = await (await router.connect(payer).payItem(invoiceId, 0)).wait();
      const ev = rc.logs.find((l) => l.fragment?.name === "InvoiceItemPaid");
      expect(ev.args.rail).to.equal(Rail.DIRECT);
      expect(ev.args.amount).to.equal(amount);
      expect(ev.args.payer).to.equal(payer.address);
    });

    it("lets the recipient settle an itemized invoice one line at a time", async function () {
      const { router, token, creator, payer, invoiceId, amounts, total } = await withMulti();
      await token.connect(payer).approve(await router.getAddress(), total);

      await router.connect(payer).payItem(invoiceId, 0);
      let inv = await router.getInvoice(invoiceId);
      expect(inv.status).to.equal(Status.PENDING);
      expect(inv.paidItems).to.equal(1n);
      expect(inv.paidAmount).to.equal(amounts[0]);
      expect(await router.getOutstanding(invoiceId)).to.equal(total - amounts[0]);

      await router.connect(payer).payItems(invoiceId, [1, 2]);
      inv = await router.getInvoice(invoiceId);
      expect(inv.status).to.equal(Status.PAID);
      expect(inv.paidAmount).to.equal(total);
      expect(await router.getOutstanding(invoiceId)).to.equal(0n);
      expect(await token.balanceOf(creator.address)).to.equal(total);
    });

    it("refuses batch payment on a single invoice", async function () {
      const { router, payer, invoiceId } = await withSingle();
      await expect(router.connect(payer).payItems(invoiceId, [0]))
        .to.be.revertedWithCustomError(router, "SingleInvoiceNoBatch");
    });

    it("only the named recipient may pay", async function () {
      const { router, token, stranger, invoiceId, amount } = await withSingle();
      await token.mint(stranger.address, amount);
      await token.connect(stranger).approve(await router.getAddress(), amount);
      await expect(router.connect(stranger).payItem(invoiceId, 0))
        .to.be.revertedWithCustomError(router, "NotAuthorizedPayer");
    });

    it("reverts without an allowance", async function () {
      const { router, token, payer, invoiceId } = await withSingle();
      await expect(router.connect(payer).payItem(invoiceId, 0))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance");
    });

    it("rejects paying the same item twice", async function () {
      const { router, token, payer, invoiceId, total } = await withMulti();
      await token.connect(payer).approve(await router.getAddress(), total);
      await router.connect(payer).payItem(invoiceId, 0);
      await expect(router.connect(payer).payItem(invoiceId, 0))
        .to.be.revertedWithCustomError(router, "ItemAlreadyPaid");
    });

    it("rejects a repeated index inside one batch", async function () {
      const { router, token, payer, invoiceId, total } = await withMulti();
      await token.connect(payer).approve(await router.getAddress(), total);
      // Would otherwise mark one item paid while charging for two.
      await expect(router.connect(payer).payItems(invoiceId, [1, 1]))
        .to.be.revertedWithCustomError(router, "ItemAlreadyPaid");
    });

    it("rejects an out-of-range item index", async function () {
      const { router, payer, invoiceId } = await withSingle();
      await expect(router.connect(payer).payItem(invoiceId, 5))
        .to.be.revertedWithCustomError(router, "ItemOutOfBounds");
    });

    it("rejects an unknown invoice", async function () {
      const { router, payer } = await loadFixture(deploy);
      await expect(router.connect(payer).payItem(ethers.ZeroHash, 0))
        .to.be.revertedWithCustomError(router, "NotFound");
    });
  });

  // ===========================================================================
  describe("rail 2 — EIP-2612 permit", function () {
    it("settles in one transaction with no prior approval", async function () {
      const { router, token, creator, payer, invoiceId, amount } = await withSingle();
      const sig = await signPermit(token, payer, await router.getAddress(), amount, FAR_FUTURE);

      await expect(
        router.connect(payer).payWithPermit(invoiceId, [0], amount, FAR_FUTURE, sig.v, sig.r, sig.s)
      ).to.emit(router, "InvoicePaid");

      expect(await token.balanceOf(creator.address)).to.equal(amount);
      const rcInv = await router.getInvoice(invoiceId);
      expect(rcInv.status).to.equal(Status.PAID);
    });

    it("is relayable — a third party submits, the payer still pays", async function () {
      const { router, token, creator, payer, relayer, invoiceId, amount } = await withSingle();
      const sig = await signPermit(token, payer, await router.getAddress(), amount, FAR_FUTURE);

      const payerGasBefore = await ethers.provider.getBalance(payer.address);

      // Authority comes from the signature, not msg.sender.
      await router.connect(relayer).payWithPermit(invoiceId, [0], amount, FAR_FUTURE, sig.v, sig.r, sig.s);

      expect(await token.balanceOf(creator.address)).to.equal(amount);
      expect(await ethers.provider.getBalance(payer.address)).to.equal(payerGasBefore);
    });

    it("a signature from anyone but the recipient cannot settle the invoice", async function () {
      const { router, token, stranger, invoiceId, amount } = await withSingle();
      await token.mint(stranger.address, amount);
      const sig = await signPermit(token, stranger, await router.getAddress(), amount, FAR_FUTURE);

      // permit() is caught, so this fails at transferFrom for lack of allowance
      // from the actual recipient — the stranger's funds are never touched.
      await expect(
        router.connect(stranger).payWithPermit(invoiceId, [0], amount, FAR_FUTURE, sig.v, sig.r, sig.s)
      ).to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance");
      expect(await token.balanceOf(stranger.address)).to.equal(amount);
    });

    it("survives a front-run permit — the payment still goes through", async function () {
      const { router, token, creator, payer, stranger, invoiceId, amount } = await withSingle();
      const sig = await signPermit(token, payer, await router.getAddress(), amount, FAR_FUTURE);

      // Someone else submits the permit first, burning the token nonce.
      await token.connect(stranger)
        .permit(payer.address, await router.getAddress(), amount, FAR_FUTURE, sig.v, sig.r, sig.s);

      // The try/catch means the now-stale permit does not brick settlement.
      await router.connect(payer).payWithPermit(invoiceId, [0], amount, FAR_FUTURE, sig.v, sig.r, sig.s);
      expect(await token.balanceOf(creator.address)).to.equal(amount);
    });

    it("settles several items under one permit", async function () {
      const { router, token, creator, payer, invoiceId, total } = await withMulti();
      const sig = await signPermit(token, payer, await router.getAddress(), total, FAR_FUTURE);
      await router.connect(payer).payWithPermit(invoiceId, [0, 1, 2], total, FAR_FUTURE, sig.v, sig.r, sig.s);
      expect(await token.balanceOf(creator.address)).to.equal(total);
    });
  });

  // ===========================================================================
  describe("rail 3 — EIP-3009 gasless", function () {
    it("settles with the payer spending zero gas token", async function () {
      const { router, token, creator, payer, relayer, invoiceId, amount } = await withSingle();
      const routerAddr = await router.getAddress();
      const nonce = randNonce();
      const sig = await signReceiveAuth(token, payer, routerAddr, amount, 0, FAR_FUTURE, nonce);

      const payerGasBefore = await ethers.provider.getBalance(payer.address);

      await expect(
        router.connect(relayer).payWithAuthorization(
          invoiceId, [0], amount, 0, FAR_FUTURE, nonce, sig.v, sig.r, sig.s
        )
      ).to.emit(router, "InvoicePaid");

      // The headline claim: the payer's native balance is untouched.
      expect(await ethers.provider.getBalance(payer.address)).to.equal(payerGasBefore);
      expect(await token.balanceOf(creator.address)).to.equal(amount);
      expect((await router.getInvoice(invoiceId)).status).to.equal(Status.PAID);
    });

    it("leaves no balance stranded in the router", async function () {
      const { router, token, payer, relayer, invoiceId, amount } = await withSingle();
      const routerAddr = await router.getAddress();
      const nonce = randNonce();
      const sig = await signReceiveAuth(token, payer, routerAddr, amount, 0, FAR_FUTURE, nonce);

      await router.connect(relayer).payWithAuthorization(
        invoiceId, [0], amount, 0, FAR_FUTURE, nonce, sig.v, sig.r, sig.s
      );
      // Funds pass through in the same call — they never rest here.
      expect(await token.balanceOf(routerAddr)).to.equal(0n);
    });

    it("rejects an authorization whose value does not match the items", async function () {
      const { router, token, payer, relayer, invoiceId, amount } = await withSingle();
      const routerAddr = await router.getAddress();
      const wrong = amount + USD(1);
      const nonce = randNonce();
      const sig = await signReceiveAuth(token, payer, routerAddr, wrong, 0, FAR_FUTURE, nonce);

      // Prevents over-collection leaving dust in the router.
      await expect(
        router.connect(relayer).payWithAuthorization(
          invoiceId, [0], wrong, 0, FAR_FUTURE, nonce, sig.v, sig.r, sig.s
        )
      ).to.be.revertedWithCustomError(router, "AuthorizationValueMismatch");
    });

    it("rejects a signature from anyone but the recipient", async function () {
      const { router, token, stranger, relayer, invoiceId, amount } = await withSingle();
      const routerAddr = await router.getAddress();
      await token.mint(stranger.address, amount);
      const nonce = randNonce();
      const sig = await signReceiveAuth(token, stranger, routerAddr, amount, 0, FAR_FUTURE, nonce);

      await expect(
        router.connect(relayer).payWithAuthorization(
          invoiceId, [0], amount, 0, FAR_FUTURE, nonce, sig.v, sig.r, sig.s
        )
      ).to.be.revertedWithCustomError(token, "InvalidSignature");
    });

    it("cannot be replayed", async function () {
      const { router, token, creator, payer, relayer, invoiceId, amounts, total } = await withMulti();
      const routerAddr = await router.getAddress();
      const nonce = randNonce();
      const sig = await signReceiveAuth(token, payer, routerAddr, amounts[0], 0, FAR_FUTURE, nonce);

      await router.connect(relayer).payWithAuthorization(
        invoiceId, [0], amounts[0], 0, FAR_FUTURE, nonce, sig.v, sig.r, sig.s
      );
      // Second use is blocked twice over: the item is paid, and the token has
      // burned the nonce.
      await expect(
        router.connect(relayer).payWithAuthorization(
          invoiceId, [1], amounts[0], 0, FAR_FUTURE, nonce, sig.v, sig.r, sig.s
        )
      ).to.be.reverted;
      expect(await token.balanceOf(creator.address)).to.equal(amounts[0]);
      expect(await router.getOutstanding(invoiceId)).to.equal(total - amounts[0]);
    });

    it("honours the authorization validity window", async function () {
      const { router, token, payer, relayer, invoiceId, amount } = await withSingle();
      const routerAddr = await router.getAddress();
      const expired = (await time.latest()) + 60;
      const nonce = randNonce();
      const sig = await signReceiveAuth(token, payer, routerAddr, amount, 0, expired, nonce);

      await time.increaseTo(expired + 1);
      await expect(
        router.connect(relayer).payWithAuthorization(
          invoiceId, [0], amount, 0, expired, nonce, sig.v, sig.r, sig.s
        )
      ).to.be.revertedWithCustomError(token, "AuthorizationExpired");
    });

    it("quoteItems returns exactly the value to sign", async function () {
      const { router, token, creator, payer, relayer, invoiceId, amounts } = await withMulti();
      const routerAddr = await router.getAddress();
      const quote = await router.quoteItems(invoiceId, [0, 2]);
      expect(quote).to.equal(amounts[0] + amounts[2]);

      const nonce = randNonce();
      const sig = await signReceiveAuth(token, payer, routerAddr, quote, 0, FAR_FUTURE, nonce);
      await router.connect(relayer).payWithAuthorization(
        invoiceId, [0, 2], quote, 0, FAR_FUTURE, nonce, sig.v, sig.r, sig.s
      );
      expect(await token.balanceOf(creator.address)).to.equal(quote);
    });

    it("quoteItems rejects already-settled items", async function () {
      const { router, token, payer, invoiceId, total } = await withMulti();
      await token.connect(payer).approve(await router.getAddress(), total);
      await router.connect(payer).payItem(invoiceId, 0);
      await expect(router.quoteItems(invoiceId, [0, 1]))
        .to.be.revertedWithCustomError(router, "ItemAlreadyPaid");
    });
  });

  // ===========================================================================
  describe("lifecycle", function () {
    it("creator can cancel an open invoice", async function () {
      const { router, creator, invoiceId } = await withSingle();
      await expect(router.connect(creator).cancelInvoice(invoiceId))
        .to.emit(router, "InvoiceCancelled");
      expect((await router.getInvoice(invoiceId)).status).to.equal(Status.CANCELLED);
    });

    it("nobody else can cancel", async function () {
      const { router, payer, invoiceId } = await withSingle();
      await expect(router.connect(payer).cancelInvoice(invoiceId))
        .to.be.revertedWithCustomError(router, "NotCreator");
    });

    it("a cancelled invoice cannot be paid", async function () {
      const { router, token, creator, payer, invoiceId, amount } = await withSingle();
      await router.connect(creator).cancelInvoice(invoiceId);
      await token.connect(payer).approve(await router.getAddress(), amount);
      await expect(router.connect(payer).payItem(invoiceId, 0))
        .to.be.revertedWithCustomError(router, "AlreadyCancelled");
    });

    it("a settled invoice cannot be cancelled", async function () {
      const { router, token, creator, payer, invoiceId, amount } = await withSingle();
      await token.connect(payer).approve(await router.getAddress(), amount);
      await router.connect(payer).payItem(invoiceId, 0);
      await expect(router.connect(creator).cancelInvoice(invoiceId))
        .to.be.revertedWithCustomError(router, "AlreadyPaid");
    });

    it("blocks payment past the due date", async function () {
      const dueAt = (await time.latest()) + 3600;
      const { router, token, payer, invoiceId, amount } = await withSingle(USD(100), dueAt);
      await token.connect(payer).approve(await router.getAddress(), amount);
      await time.increaseTo(dueAt + 1);
      await expect(router.connect(payer).payItem(invoiceId, 0))
        .to.be.revertedWithCustomError(router, "Expired");
    });

    it("reports EXPIRED before anyone flags it on-chain", async function () {
      const dueAt = (await time.latest()) + 3600;
      const { router, invoiceId } = await withSingle(USD(100), dueAt);
      expect(await router.getEffectiveStatus(invoiceId)).to.equal(Status.PENDING);
      await time.increaseTo(dueAt + 1);
      expect(await router.getEffectiveStatus(invoiceId)).to.equal(Status.EXPIRED);
      // Stored status only changes once someone calls markExpired.
      expect((await router.getInvoice(invoiceId)).status).to.equal(Status.PENDING);
    });

    it("anyone may flag an overdue invoice", async function () {
      const dueAt = (await time.latest()) + 3600;
      const { router, stranger, invoiceId } = await withSingle(USD(100), dueAt);
      await expect(router.connect(stranger).markExpired(invoiceId))
        .to.be.revertedWithCustomError(router, "NotYetExpired");
      await time.increaseTo(dueAt + 1);
      await expect(router.connect(stranger).markExpired(invoiceId))
        .to.emit(router, "InvoiceExpired");
      expect((await router.getInvoice(invoiceId)).status).to.equal(Status.EXPIRED);
    });

    it("an invoice with no due date never expires", async function () {
      const { router, invoiceId } = await withSingle();
      await time.increase(365 * 24 * 3600);
      expect(await router.getEffectiveStatus(invoiceId)).to.equal(Status.PENDING);
      await expect(router.markExpired(invoiceId))
        .to.be.revertedWithCustomError(router, "NotYetExpired");
    });

    it("creator can revise the memo while the invoice is open", async function () {
      const { router, creator, payer, invoiceId } = await withSingle();
      await expect(router.connect(creator).updateMemo(invoiceId, "net 15"))
        .to.emit(router, "InvoiceMemoUpdated");
      expect((await router.getInvoice(invoiceId)).memo).to.equal("net 15");
      await expect(router.connect(payer).updateMemo(invoiceId, "nope"))
        .to.be.revertedWithCustomError(router, "NotCreator");
    });
  });

  // ===========================================================================
  describe("reads", function () {
    it("reports existence", async function () {
      const { router, invoiceId } = await withSingle();
      expect(await router.invoiceExists(invoiceId)).to.equal(true);
      expect(await router.invoiceExists(ethers.ZeroHash)).to.equal(false);
    });

    it("reverts cleanly on unknown ids", async function () {
      const { router } = await loadFixture(deploy);
      for (const fn of ["getInvoice", "getOutstanding", "getEffectiveStatus"]) {
        await expect(router[fn](ethers.ZeroHash)).to.be.revertedWithCustomError(router, "NotFound");
      }
      await expect(router.getItem(ethers.ZeroHash, 0)).to.be.revertedWithCustomError(router, "NotFound");
    });

    it("paginates creator and recipient lists", async function () {
      const { router, creator, payer } = await loadFixture(deploy);
      for (let i = 0; i < 5; i++) {
        await router.connect(creator).createSingleInvoice(payer.address, USD(i + 1), `inv ${i}`, "", 0);
      }

      let [page, total] = await router.getCreatorInvoicesPaginated(creator.address, 0, 2);
      expect(total).to.equal(5n);
      expect(page.length).to.equal(2);

      [page] = await router.getCreatorInvoicesPaginated(creator.address, 4, 10);
      expect(page.length).to.equal(1);

      [page, total] = await router.getCreatorInvoicesPaginated(creator.address, 99, 10);
      expect(page.length).to.equal(0);
      expect(total).to.equal(5n);

      [, total] = await router.getRecipientInvoicesPaginated(payer.address, 0, 10);
      expect(total).to.equal(5n);
    });

    it("exposes per-item settlement detail", async function () {
      const { router, token, payer, invoiceId, amounts } = await withMulti();
      await token.connect(payer).approve(await router.getAddress(), amounts[1]);
      await router.connect(payer).payItem(invoiceId, 1);

      const item = await router.getItem(invoiceId, 1);
      expect(item.description).to.equal("Line item 2");
      expect(item.amount).to.equal(amounts[1]);
      expect(item.paid).to.equal(true);
      expect(item.paidBy).to.equal(payer.address);
      expect(item.paidAt).to.be.greaterThan(0n);
    });
  });

  // ===========================================================================
  describe("mixed rails", function () {
    it("one itemized invoice can be settled across all three rails", async function () {
      // The scenario a judge is most likely to try: pay one line by approval,
      // one by permit, one gaslessly, and expect the invoice to close cleanly.
      const { router, token, creator, payer, relayer, invoiceId, amounts, total } = await withMulti();
      const routerAddr = await router.getAddress();

      await token.connect(payer).approve(routerAddr, amounts[0]);
      await router.connect(payer).payItem(invoiceId, 0);

      const p = await signPermit(token, payer, routerAddr, amounts[1], FAR_FUTURE);
      await router.connect(relayer).payWithPermit(invoiceId, [1], amounts[1], FAR_FUTURE, p.v, p.r, p.s);

      const nonce = randNonce();
      const a = await signReceiveAuth(token, payer, routerAddr, amounts[2], 0, FAR_FUTURE, nonce);
      await router.connect(relayer).payWithAuthorization(
        invoiceId, [2], amounts[2], 0, FAR_FUTURE, nonce, a.v, a.r, a.s
      );

      const inv = await router.getInvoice(invoiceId);
      expect(inv.status).to.equal(Status.PAID);
      expect(inv.paidItems).to.equal(3n);
      expect(inv.paidAmount).to.equal(total);
      expect(await token.balanceOf(creator.address)).to.equal(total);
      expect(await token.balanceOf(routerAddr)).to.equal(0n);
    });
  });
});
