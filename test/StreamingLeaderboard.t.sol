// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.23;

import { Test } from "forge-std/Test.sol";
import { Vm } from "forge-std/Vm.sol";
import { ISuperfluid, ISuperToken } from
    "@superfluid-finance/ethereum-contracts/contracts/interfaces/superfluid/ISuperfluid.sol";
import { ISuperApp } from
    "@superfluid-finance/ethereum-contracts/contracts/interfaces/superfluid/ISuperApp.sol";
import { ISuperAgreement } from
    "@superfluid-finance/ethereum-contracts/contracts/interfaces/superfluid/ISuperAgreement.sol";
import { ISuperfluidPool } from
    "@superfluid-finance/ethereum-contracts/contracts/interfaces/agreements/gdav1/ISuperfluidPool.sol";
import { ISETH } from "@superfluid-finance/ethereum-contracts/contracts/interfaces/tokens/ISETH.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import { StreamingLeaderboardFactory } from "../contracts/streaming/StreamingLeaderboardFactory.sol";
import { StreamingLeaderboard } from "../contracts/v1.3/streaming/StreamingLeaderboard.sol";
import { Markee } from "../contracts/v1.3/Markee.sol";
import { LeaderboardFactory } from "../contracts/v1.3/LeaderboardFactory.sol";
import { Leaderboard } from "../contracts/v1.3/Leaderboard.sol";

// Minimal external interfaces for driving Superfluid from test EOAs.
interface ICFAForwarder {
    function updateFlowOperatorPermissions(ISuperToken token, address operator, uint8 permissions, int96 allowance) external returns (bool);
    function getFlowOperatorPermissions(ISuperToken token, address sender, address operator) external view returns (uint8, int96);
    function createFlow(ISuperToken token, address sender, address receiver, int96 flowrate, bytes memory userData)
        external returns (bool);
    function updateFlow(ISuperToken token, address sender, address receiver, int96 flowrate, bytes memory userData)
        external returns (bool);
    function deleteFlow(ISuperToken token, address sender, address receiver, bytes memory userData)
        external returns (bool);
    function getFlowrate(ISuperToken token, address sender, address receiver) external view returns (int96);
}

interface IGDAForwarder {
    function connectPool(ISuperfluidPool pool, bytes memory userData) external returns (bool);
    function isMemberConnected(ISuperfluidPool pool, address member) external view returns (bool);
}

interface IGDAConnectPermission {
    function setConnectPermission(bool allow) external;
}

interface IGov {
    function setAppRegistrationKey(
        ISuperfluid host,
        address deployer,
        string memory registrationKey,
        uint256 expirationTs
    ) external;
}

interface IOwnable {
    function owner() external view returns (address);
}

interface IMarkee {
    function pricingStrategy() external view returns (address);
    function owner() external view returns (address);
    function setPricingStrategy(address newStrategy) external;
    function totalFundsAdded() external view returns (uint256);
    function initialize(
        address owner_,
        address pricingStrategy_,
        string calldata initialMessage,
        string calldata name_,
        uint256 historicalFunds
    ) external;
}

interface IPermitToken {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external;
    function nonces(address owner) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

interface ICFAv1Agreement {
    function createFlow(ISuperToken token, address receiver, int96 flowRate, bytes calldata ctx)
        external returns (bytes memory);
    function updateFlow(ISuperToken token, address receiver, int96 flowRate, bytes calldata ctx)
        external returns (bytes memory);
    function deleteFlow(ISuperToken token, address sender, address receiver, bytes calldata ctx)
        external returns (bytes memory);
}

interface IGDAv1Agreement {
    function connectPool(ISuperfluidPool pool, bytes calldata ctx) external returns (bytes memory);
}

/// @notice Base-mainnet fork tests for the Option B streaming strategy. Reads BASE_RPC_URL from env,
/// forking at a pinned block (override with FORK_BLOCK).
/// Run: BASE_RPC_URL=<base-rpc> forge test --match-contract StreamingLeaderboardTest -vvv
contract StreamingLeaderboardTest is Test {
    // ─── Base (chain 8453) addresses ──────────────────────────────────────────
    address constant HOST = 0x4C073B3baB6d8826b8C5b229f3cfdC1eC6E47E74;
    ISuperToken constant ETHX = ISuperToken(0x46fd5cfB4c12D87acD3a13e92BAa53240C661D93);
    ICFAForwarder constant CFA = ICFAForwarder(0xcfA132E353cB4E398080B9700609bb008eceB125);
    IGDAForwarder constant GDA = IGDAForwarder(0x6DA13Bde224A05a288748d857b9e7DDEffd1dE08);
    address constant REVNET_TERMINAL = 0x130f5Dd2bD8805443Cf41755253D778a75a67f53;
    uint256 constant REVNET_PROJECT = 7;

    /// Pinned so a RevNet redeploy or ruleset change on live Base cannot turn these tests red.
    /// Override with FORK_BLOCK=<n> when moving to a newer deployment.
    uint256 constant DEFAULT_FORK_BLOCK = 48400000;

    uint256 constant SECONDS_IN_MONTH = 2628000;
    uint256 constant BUFFER_PERIOD = 14400;
    uint256 constant BPS = 10000;
    bytes32 constant PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");

    StreamingLeaderboardFactory factory;
    StreamingLeaderboard board;
    address boardImplementation;
    address markeeImplementation;
    address admin = makeAddr("admin");
    address beneficiary = makeAddr("beneficiary");
    address seedMarkee;

    function setUp() public {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), vm.envOr("FORK_BLOCK", DEFAULT_FORK_BLOCK));

        // Sanity: the SF infra we depend on exists on this fork.
        assertGt(address(ETHX).code.length, 0, "ETHx missing");
        assertGt(HOST.code.length, 0, "host missing");
        assertGt(address(CFA).code.length, 0, "CFA forwarder missing");
        assertGt(address(GDA).code.length, 0, "GDA forwarder missing");

        boardImplementation = _boardImplementation();
        markeeImplementation = address(new Markee());
        factory = _deployFactory(boardImplementation, markeeImplementation);
        assertEq(factory.leaderboardImplementation(), boardImplementation, "board impl not stored");
        assertEq(factory.markeeImplementation(), markeeImplementation, "markee impl not stored");

        // Authorize the factory to register SuperApps on the permissioned Base host (governance action;
        // in production the SF multisig does this once). Legacy default registration key is "k1".
        ISuperfluid host = ISuperfluid(HOST);
        address gov = address(host.getGovernance());
        address govOwner = IOwnable(gov).owner();
        vm.prank(govOwner);
        IGov(gov).setAppRegistrationKey(host, address(factory), "k1", type(uint256).max);

        (address b, address s) = factory.createLeaderboard(beneficiary, "Test Board", "Open Internet", "openinternet");
        board = StreamingLeaderboard(payable(b));
        seedMarkee = s;
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    function _boardImplementation() internal virtual returns (address) {
        return address(new StreamingLeaderboard(ISuperfluid(HOST), ETHX, address(this)));
    }

    function _deployFactory(address boardImpl, address markeeImpl)
        internal
        returns (StreamingLeaderboardFactory)
    {
        return new StreamingLeaderboardFactory(
            ISuperfluid(HOST), ETHX, boardImpl, markeeImpl, REVNET_TERMINAL, REVNET_PROJECT, address(0), admin
        );
    }

    function _rate(uint256 monthlyWei) internal pure returns (int96) {
        return int96(int256(monthlyWei / SECONDS_IN_MONTH));
    }

    function _fund(address who) internal {
        vm.deal(who, 100 ether);
        vm.startPrank(who);
        ISETH(address(ETHX)).upgradeByETH{value: 50 ether}();
        IERC20(address(ETHX)).approve(address(board), type(uint256).max);
        vm.stopPrank();
    }

    function _backer(string memory name) internal returns (address who) {
        who = makeAddr(name);
        _fund(who);
    }

    /// @dev Deposit buffer, connect to the Markee's pool, then open the inbound stream tagged with the Markee.
    function _open(address who, address markee, int96 rate) internal {
        uint256 deposit = uint256(uint96(rate)) * BUFFER_PERIOD;
        vm.startPrank(who);
        board.depositBuffer(who, deposit);
        GDA.connectPool(board.poolOf(markee), "");
        CFA.createFlow(ETHX, who, address(board), rate, abi.encode(markee));
        vm.stopPrank();
    }

    function _newMarkee(string memory msg_, string memory name_) internal returns (address m) {
        address creator = makeAddr(string.concat("creator-", name_));
        vm.prank(creator);
        m = board.createMarkee(msg_, name_);
    }

    function _notJailed() internal view {
        _notJailed(address(board));
    }

    function _notJailed(address app) internal view {
        assertFalse(ISuperfluid(HOST).isAppJailed(ISuperApp(app)), "app jailed");
    }

    /// @dev Counts the factory's two implementation events since the last vm.recordLogs().
    function _countImplementationEvents() internal returns (uint256 boardEvents, uint256 markeeEvents) {
        bytes32 boardTopic = keccak256("LeaderboardImplementationChanged(address,address)");
        bytes32 markeeTopic = keccak256("MarkeeImplementationChanged(address,address)");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(factory) || logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] == boardTopic) boardEvents++;
            else if (logs[i].topics[0] == markeeTopic) markeeEvents++;
        }
    }

    /// @dev Reads the implementation out of an EIP-1167 proxy: 10-byte prefix, then the address.
    function _implOf(address proxy) internal view returns (address impl) {
        bytes memory code = proxy.code;
        assertEq(code.length, 45, "not an EIP-1167 clone");
        assembly {
            impl := shr(96, mload(add(code, 0x2a)))
        }
    }

    function _beneficiaryFlow() internal view returns (int96) {
        return CFA.getFlowrate(ETHX, address(board), beneficiary);
    }

    // ─── Tests ────────────────────────────────────────────────────────────────

    function test_setup_registersSuperApp_notJailed() public view {
        assertTrue(ISuperfluid(HOST).isApp(ISuperApp(address(board))), "not registered as app");
        _notJailed();
        assertEq(factory.leaderboardCount(), 1);
        assertTrue(board.isMarkeeOnLeaderboard(seedMarkee), "seed markee not registered");
        assertTrue(address(board.poolOf(seedMarkee)) != address(0), "seed pool not created");
    }

    function test_createMarkee_createsPool() public {
        address m = _newMarkee("hello", "alpha");
        assertTrue(board.isMarkeeOnLeaderboard(m));
        assertTrue(address(board.poolOf(m)) != address(0), "pool not created");
    }

    function test_firstBacker_becomesTop_andBeneficiaryStreamOpens() public {
        address m = _newMarkee("msg", "alpha");
        int96 r = _rate(0.02 ether);
        address backer = _backer("backerA");
        _open(backer, m, r);

        assertEq(board.topMarkee(), m, "not top");
        assertEq(board.aggregateRate(m), uint256(uint96(r)), "aggregate wrong");

        int96 expected = int96(int256(uint256(uint96(r)) * 6200 / BPS));
        assertEq(_beneficiaryFlow(), expected, "beneficiary flow != 62%");
        _notJailed();
    }

    function test_secondMarkee_overtakes_autoFlipInCallback() public {
        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");

        _open(_backer("backerA"), a, _rate(0.01 ether));
        assertEq(board.topMarkee(), a, "A should be top");

        _open(_backer("backerB"), b, _rate(0.02 ether));
        assertEq(board.topMarkee(), b, "B should auto-flip to top");
        assertEq(board.refundRate(a), board.aggregateRate(a), "old top A not refunded at its aggregate");
        assertEq(board.refundRate(b), 0, "new top B should not be refunded");
        _notJailed();
    }

    function test_loserRefund_netZero() public {
        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");

        address backerA = _backer("backerA");
        _open(backerA, a, _rate(0.01 ether)); // A becomes top
        _open(_backer("backerB"), b, _rate(0.03 ether)); // B overtakes; A becomes loser, refunded

        // A's pool refund rate equals A's aggregate → A's backer nets ≈ zero.
        assertEq(board.refundRate(a), board.aggregateRate(a), "refund != aggregate");
        assertGt(board.refundRate(a), 0, "no refund flowing to loser");
        _notJailed();
    }

    function test_multiWalletAggregate_sums() public {
        address m = _newMarkee("m", "alpha");
        int96 r1 = _rate(0.01 ether);
        int96 r2 = _rate(0.015 ether);
        _open(_backer("w1"), m, r1);
        _open(_backer("w2"), m, r2);

        assertEq(board.aggregateRate(m), uint256(uint96(r1)) + uint256(uint96(r2)), "aggregate != sum");
        assertEq(board.topMarkee(), m);
        _notJailed();
    }

    function test_decay_thenClaimTop_flips() public {
        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");

        address backerA = _backer("backerA");
        _open(backerA, a, _rate(0.03 ether)); // A top
        _open(_backer("backerB"), b, _rate(0.02 ether)); // B loser (< A)
        assertEq(board.topMarkee(), a);

        // A decays below B (no auto-flip on decay).
        vm.prank(backerA);
        CFA.updateFlow(ETHX, backerA, address(board), _rate(0.005 ether), abi.encode(a));
        assertEq(board.topMarkee(), a, "should remain stale-top after decay");
        assertLt(board.aggregateRate(a), board.aggregateRate(b), "A should now be below B");

        // Permissionless poke promotes B.
        board.claimTop(b);
        assertEq(board.topMarkee(), b, "claimTop did not flip");
        assertEq(board.refundRate(b), 0, "new top should not be refunded");
        _notJailed();
    }

    function test_noDeposit_inboundStreamRejected() public {
        address m = _newMarkee("m", "alpha");
        address who = makeAddr("nodeposit");
        vm.deal(who, 100 ether);
        vm.startPrank(who);
        ISETH(address(ETHX)).upgradeByETH{value: 50 ether}();
        vm.expectRevert();
        CFA.createFlow(ETHX, who, address(board), _rate(0.01 ether), abi.encode(m));
        vm.stopPrank();
    }

    function test_closeStream_jailSafe() public {
        address m = _newMarkee("m", "alpha");
        address backer = _backer("backerA");
        _open(backer, m, _rate(0.02 ether));
        assertEq(board.topMarkee(), m);

        vm.prank(backer);
        CFA.deleteFlow(ETHX, backer, address(board), "");

        assertEq(board.aggregateRate(m), 0, "aggregate not cleared on close");
        assertEq(board.backerMarkee(backer), address(0), "backer not cleared");
        _notJailed();
    }

    // ─── Settlement accumulator ────────────────────────────────────────────────

    function _r(int96 rate) internal pure returns (uint256) {
        return uint256(uint96(rate));
    }

    function test_settlementAccrues_overTime() public {
        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.02 ether);
        address backer = _backer("backerA");
        _open(backer, m, r);
        assertEq(board.topMarkee(), m);
        assertEq(board.pendingSettlement(backer), 0, "should accrue nothing at t0");

        uint256 dt = 30 days;
        vm.warp(block.timestamp + dt);

        // RevNet share is 38% (10000 - percentToBeneficiary 6200) of the top inflow over time.
        uint256 expected = _r(r) * dt * (BPS - factory.percentToBeneficiary()) / BPS;
        assertApproxEqRel(board.pendingSettlement(backer), expected, 1e15, "accrual != ~38% of inflow");
        _notJailed();
    }

    function test_settlementProRata_byFlowRate() public {
        address m = _newMarkee("m", "alpha");
        int96 r1 = _rate(0.01 ether);
        int96 r2 = _rate(0.03 ether);
        address w1 = _backer("w1");
        address w2 = _backer("w2");
        _open(w1, m, r1);
        _open(w2, m, r2);

        vm.warp(block.timestamp + 15 days);

        uint256 p1 = board.pendingSettlement(w1);
        uint256 p2 = board.pendingSettlement(w2);
        assertGt(p1, 0, "w1 accrued nothing");
        assertGt(p2, 0, "w2 accrued nothing");
        // p1/p2 == r1/r2  →  p1*r2 == p2*r1
        assertApproxEqRel(p1 * _r(r2), p2 * _r(r1), 1e15, "settlement not pro-rata to flow rate");
        _notJailed();
    }

    function test_topFlip_freezesOldTopAccrual() public {
        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");
        address backerA = _backer("backerA");
        address backerB = _backer("backerB");

        _open(backerA, a, _rate(0.01 ether)); // A top
        vm.warp(block.timestamp + 10 days);

        _open(backerB, b, _rate(0.02 ether)); // B overtakes → auto-flip in callback
        assertEq(board.topMarkee(), b, "B should be top after overtake");

        uint256 paAtFlip = board.pendingSettlement(backerA);
        assertGt(paAtFlip, 0, "A backer should have accrued while #1");
        assertEq(board.pendingSettlement(backerB), 0, "B accrual starts at the flip");

        vm.warp(block.timestamp + 10 days);
        assertEq(board.pendingSettlement(backerA), paAtFlip, "A accrual must freeze once it loses #1");
        assertGt(board.pendingSettlement(backerB), 0, "B accrual must grow while #1");
        _notJailed();
    }

    function test_settle_directWhenRevNetDisabled() public {
        vm.prank(admin);
        factory.setRevNetEnabled(false);

        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.02 ether);
        address backer = _backer("backerA");
        _open(backer, m, r);
        vm.warp(block.timestamp + 30 days);

        uint256 pending = board.pendingSettlement(backer);
        assertGt(pending, 0, "nothing to settle");

        uint256 balBefore = backer.balance;
        address[] memory arr = new address[](1);
        arr[0] = backer;
        board.settle(arr);

        assertApproxEqAbs(backer.balance - balBefore, pending, 1e9, "backer did not receive ~pending ETH");
        assertEq(board.claimable(backer), 0, "claimable not cleared");
        assertApproxEqAbs(board.pendingSettlement(backer), 0, 1e9, "pending not reset after settle");
        _notJailed();
    }

    function test_settle_afterClose_paysRealizedClaimable() public {
        vm.prank(admin);
        factory.setRevNetEnabled(false);

        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.02 ether);
        address backer = _backer("backerA");
        _open(backer, m, r);
        vm.warp(block.timestamp + 20 days);

        vm.prank(backer);
        CFA.deleteFlow(ETHX, backer, address(board), ""); // close realizes accrual into claimable
        uint256 claim = board.claimable(backer);
        assertGt(claim, 0, "close did not realize accrual into claimable");
        assertEq(board.backerMarkee(backer), address(0), "backer not cleared on close");

        uint256 balBefore = backer.balance;
        address[] memory arr = new address[](1);
        arr[0] = backer;
        board.settle(arr);

        assertApproxEqAbs(backer.balance - balBefore, claim, 1e9, "settle did not pay realized claimable");
        assertEq(board.claimable(backer), 0, "claimable not cleared");
        _notJailed();
    }

    function test_settle_viaLiveRevNet() public {
        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.02 ether);
        address backer = _backer("backerA");
        _open(backer, m, r);
        vm.warp(block.timestamp + 30 days);

        uint256 pending = board.pendingSettlement(backer);
        assertGt(pending, 0, "nothing to settle");

        uint256 ethxBefore = IERC20(address(ETHX)).balanceOf(address(board));
        address[] memory arr = new address[](1);
        arr[0] = backer;
        board.settle(arr); // routes through the live Juicebox terminal (REVNET_PROJECT) on the fork

        assertEq(board.claimable(backer), 0, "claimable not cleared");
        uint256 ethxAfter = IERC20(address(ETHX)).balanceOf(address(board));
        assertApproxEqRel(ethxBefore - ethxAfter, pending, 2e16, "contract ETHx did not drop by ~settled amount");
        _notJailed();
    }

    // ─── Jail-safety / liquidation ──────────────────────────────────────────────

    bytes32 constant CFA_ID = keccak256("org.superfluid-finance.agreements.ConstantFlowAgreement.v1");

    function _critical(address a) internal view returns (bool) {
        return ETHX.isAccountCriticalNow(a);
    }

    /// @dev Liquidate an insolvent backer's inbound stream as an unrelated third party. Goes through
    ///      the CFA's `deleteFlow` (the liquidation branch) directly — the CFAv1Forwarder would route
    ///      a third party to `deleteFlowByOperator` (ACL), which has no liquidation permission.
    function _liquidate(address backer) internal {
        ISuperfluid host = ISuperfluid(HOST);
        ISuperAgreement cfa = host.getAgreementClass(CFA_ID);
        bytes memory callData = abi.encodeWithSignature(
            "deleteFlow(address,address,address,bytes)", address(ETHX), backer, address(board), new bytes(0)
        );
        vm.prank(makeAddr("liquidator"));
        host.callAgreement(cfa, callData, new bytes(0));
    }

    /// @dev Open a backer with generous funding (so the stream opens cleanly), then strip its free
    ///      ETHx so only the locked stream buffer remains — it goes critical (liquidatable) within the
    ///      buffer period. Top-spot backers get no refund, so they CAN become insolvent (losers are
    ///      refunded ≈ net-zero and never do).
    function _openThenDrain(string memory name, address markee, int96 rate) internal returns (address who) {
        who = _backer(name);
        _open(who, markee, rate);
        vm.startPrank(who);
        IERC20(address(ETHX)).transfer(address(0xdEaD), IERC20(address(ETHX)).balanceOf(who));
        vm.stopPrank();
    }

    /// @notice A small top-spot backer goes insolvent and is force-closed by a third-party liquidator
    ///         while a well-funded co-backer keeps the contract solvent. The termination callback must
    ///         not jail the SuperApp, and the ranking/aggregate must self-correct.
    function test_liquidation_topBacker_withCobacker_jailSafe() public {
        address m = _newMarkee("m", "alpha");
        int96 rBig = _rate(0.1 ether);
        int96 rSmall = _rate(0.02 ether);
        address big = _backer("bigBacker");
        _open(big, m, rBig);
        address small = _openThenDrain("smallBacker", m, rSmall);
        assertEq(board.topMarkee(), m, "markee should be top");
        assertEq(board.aggregateRate(m), _r(rBig) + _r(rSmall), "aggregate != big+small");

        vm.warp(block.timestamp + 6 hours);
        assertTrue(_critical(small), "small backer should be liquidatable");
        assertFalse(_critical(big), "big backer must stay solvent");

        _liquidate(small); // third-party liquidation via the CFA delete path

        _notJailed();
        assertEq(board.backerMarkee(small), address(0), "liquidated backer not cleared");
        assertEq(board.aggregateRate(m), _r(rBig), "aggregate should drop to the surviving backer");
        assertEq(board.topRate(), _r(rBig), "topRate not corrected");
        assertGt(_beneficiaryFlow(), int96(0), "beneficiary stream should continue at reduced rate");
    }

    /// @notice The harder case: the SOLE top backer goes insolvent (so the contract itself drains) and
    ///         is liquidated. The termination callback must still not jail the app.
    function test_liquidation_soleTopBacker_jailSafe() public {
        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.05 ether);
        address small = _openThenDrain("soleBacker", m, r);
        assertEq(board.topMarkee(), m);

        vm.warp(block.timestamp + 10 hours); // past the contract's own buffer, so it is insolvent too
        assertTrue(_critical(small), "sole backer should be liquidatable");

        _liquidate(small);

        _notJailed();
        assertEq(board.backerMarkee(small), address(0), "backer not cleared");
        assertEq(board.aggregateRate(m), 0, "aggregate not cleared");
        assertEq(board.topRate(), 0, "topRate not cleared");
    }

    /// @notice Closing the last backer of a loser Markee exercises the refund-lowering termination path
    ///         (distributeFlow → 0 on a now-empty pool). Must be jail-safe.
    function test_close_lastLoserBacker_jailSafe() public {
        address top = _newMarkee("top", "alpha");
        address loser = _newMarkee("loser", "bravo");
        _open(_backer("topBacker"), top, _rate(0.1 ether));
        address loserBacker = _backer("loserBacker");
        _open(loserBacker, loser, _rate(0.02 ether));
        assertEq(board.topMarkee(), top, "well-funded markee should be top");
        assertEq(board.refundRate(loser), board.aggregateRate(loser), "loser should be refunded at its aggregate");

        vm.prank(loserBacker);
        CFA.deleteFlow(ETHX, loserBacker, address(board), "");

        _notJailed();
        assertEq(board.aggregateRate(loser), 0, "loser aggregate not cleared");
        assertEq(board.refundRate(loser), 0, "refund not stopped after last loser backer left");
        assertEq(board.backerMarkee(loserBacker), address(0), "loser backer not cleared");
    }

    /// @notice If the beneficiary force-closes the contract's outflow to itself, a later top-backer
    ///         termination must NOT try to re-create that stream inside the no-revert callback (a
    ///         create can revert on buffer → jail). The beneficiary renounced it (no one loses money),
    ///         and the stream self-heals on the next organic flow event on the #1 Markee.
    function test_beneficiaryClosesOutflow_thenTermination_jailSafe() public {
        address m = _newMarkee("m", "alpha");
        int96 r1 = _rate(0.05 ether);
        int96 r2 = _rate(0.03 ether);
        address b1 = _backer("b1");
        address b2 = _backer("b2");
        _open(b1, m, r1);
        _open(b2, m, r2);
        assertGt(_beneficiaryFlow(), int96(0), "beneficiary stream should be open");

        // A receiver may delete its own inbound flow: beneficiary closes the contract's outflow.
        vm.prank(beneficiary);
        CFA.deleteFlow(ETHX, address(board), beneficiary, "");
        assertEq(_beneficiaryFlow(), int96(0), "beneficiary stream should be closed");

        // A top backer now closes — the termination callback must stay jail-safe (no re-create).
        vm.prank(b2);
        CFA.deleteFlow(ETHX, b2, address(board), "");
        _notJailed();
        assertEq(board.aggregateRate(m), _r(r1), "aggregate should drop to the remaining backer");
        assertEq(_beneficiaryFlow(), int96(0), "termination must not re-create the beneficiary stream");

        // The next organic flow event on the #1 Markee re-creates the deferred beneficiary stream.
        int96 r3 = _rate(0.04 ether);
        _open(_backer("b3"), m, r3);
        _notJailed();
        int96 expected = int96(int256(_r(r1 + r3) * factory.percentToBeneficiary() / BPS));
        assertEq(_beneficiaryFlow(), expected, "next organic bid should restore the beneficiary stream");
    }

    /// @notice Full cross-contract migration-in handoff: a Markee living on a legacy v1.3 lump-sum
    ///         Leaderboard is re-pointed to the streaming board (preserving its address), registered
    ///         here, and is then fully live for streaming. Exercises the real two-step flow —
    ///         legacy `migratePricingStrategy` → streaming `registerExistingMarkees` — and the
    ///         `pricingStrategy == this` invariant the registration now enforces.
    function test_migrationIn_fullHandoff_fromLegacyLeaderboard() public {
        // 1. Stand up a legacy v1.3 leaderboard on the same fork.
        LeaderboardFactory legacyFactory =
            new LeaderboardFactory("Legacy", "legacy", REVNET_TERMINAL, REVNET_PROJECT, address(0), admin);
        (address legacyBoardAddr,) = legacyFactory.createLeaderboard(beneficiary, "Legacy Board");
        Leaderboard legacyBoard = Leaderboard(legacyBoardAddr); // legacy admin == this test contract

        // 2. Create a real, paid Markee on the legacy leaderboard (lump-sum model routes via Markee.pay).
        address creator = makeAddr("legacyCreator");
        vm.deal(creator, 1 ether);
        vm.prank(creator);
        address markee = legacyBoard.createMarkee{value: 0.01 ether}("legacy msg", "legacyName");
        assertEq(IMarkee(markee).pricingStrategy(), legacyBoardAddr, "markee should start on the legacy board");

        // 3. Hand it off: the legacy board re-points the Markee's strategy to the streaming board.
        legacyBoard.migratePricingStrategy(markee, address(board));
        assertEq(IMarkee(markee).pricingStrategy(), address(board), "markee not re-pointed to streaming board");

        // 4. The streaming board registers it — same address, fresh GDA pool. The pricingStrategy
        //    invariant now gates this (a non-handed-off address would revert here).
        address[] memory arr = new address[](1);
        arr[0] = markee;
        board.registerExistingMarkees(arr);
        assertTrue(board.isMarkeeOnLeaderboard(markee), "migrated markee not registered on streaming board");
        assertTrue(address(board.poolOf(markee)) != address(0), "no GDA pool created for migrated markee");

        // 5. The migrated Markee is fully live: a backer can stream into it and it ranks #1.
        address backer = _backer("backerA");
        _open(backer, markee, _rate(0.03 ether));
        assertEq(board.topMarkee(), markee, "migrated markee should rank once backed");
        assertGt(_beneficiaryFlow(), int96(0), "beneficiary stream should open for the migrated markee");
        _notJailed();
    }

    /// @notice registerExistingMarkees rejects an address that has NOT been handed off to this strategy
    ///         (its pricingStrategy still points elsewhere) — prevents registering half-migrated Markees.
    function test_registerExistingMarkees_rejectsNotHandedOff() public {
        LeaderboardFactory legacyFactory =
            new LeaderboardFactory("Legacy", "legacy", REVNET_TERMINAL, REVNET_PROJECT, address(0), admin);
        (address legacyBoardAddr,) = legacyFactory.createLeaderboard(beneficiary, "Legacy Board");

        address creator = makeAddr("legacyCreator");
        vm.deal(creator, 1 ether);
        vm.prank(creator);
        address markee = Leaderboard(legacyBoardAddr).createMarkee{value: 0.01 ether}("m", "n");

        // Still on the legacy board (no migratePricingStrategy call) → registration must revert.
        address[] memory arr = new address[](1);
        arr[0] = markee;
        vm.expectRevert(StreamingLeaderboard.MarkeeNotMigrated.selector);
        board.registerExistingMarkees(arr);
    }

    // ─── Legacy grandfather floor (migrated lump-sum spots hold #1 until overtaken) ──

    /// @dev Stand up a fresh legacy v1.3 board, create a paid Markee on it, hand it off to the streaming
    ///      board, and register it — the real migration path. Returns the (address-preserved) Markee.
    function _migrateInPaidMarkee(uint256 payWei, string memory salt) internal returns (address markee) {
        LeaderboardFactory legacyFactory =
            new LeaderboardFactory("Legacy", "legacy", REVNET_TERMINAL, REVNET_PROJECT, address(0), admin);
        (address legacyBoardAddr,) = legacyFactory.createLeaderboard(beneficiary, "Legacy Board");
        Leaderboard legacyBoard = Leaderboard(legacyBoardAddr); // legacy admin == this test contract

        address creator = makeAddr(string.concat("legacyCreator-", salt));
        vm.deal(creator, 10 ether);
        vm.prank(creator);
        markee = legacyBoard.createMarkee{value: payWei}("legacy", salt);

        legacyBoard.migratePricingStrategy(markee, address(board));
        address[] memory arr = new address[](1);
        arr[0] = markee;
        board.registerExistingMarkees(arr); // streaming board admin == this test contract
    }

    /// @notice The customer requirement: a migrated lump-sum Markee with no stream holds #1, a stream
    ///         BELOW its grandfather floor does not overtake it (and is refunded as a loser), and a
    ///         stream ABOVE the floor does overtake it and starts paying the beneficiary.
    function test_legacyFloor_holdsTopUntilStreamOvertakes() public {
        address L = _migrateInPaidMarkee(0.03 ether, "L");
        assertEq(board.topMarkee(), L, "migrated legacy markee should hold #1 by its floor");
        assertGt(board.legacyFloorRate0(L), 0, "legacy floor not captured at migration");
        assertEq(_beneficiaryFlow(), int96(0), "a pre-paid legacy top must not open a beneficiary stream");

        uint256 floorMonthly = board.currentLegacyFloor(L) * SECONDS_IN_MONTH;
        assertGt(floorMonthly, 0, "no live floor");

        // A stream below the floor does NOT overtake — legacy keeps #1, the streamer is a refunded loser.
        address low = _newMarkee("low", "low");
        _open(_backer("bLow"), low, _rate(floorMonthly / 2));
        assertEq(board.topMarkee(), L, "sub-floor stream must not overtake the legacy spot");
        assertEq(board.refundRate(low), board.aggregateRate(low), "sub-floor streamer should be refunded (loser)");
        assertEq(_beneficiaryFlow(), int96(0), "no beneficiary stream while the legacy spot still holds #1");

        // A stream above the floor overtakes — it becomes #1 and starts paying the beneficiary.
        address high = _newMarkee("high", "high");
        _open(_backer("bHigh"), high, _rate(floorMonthly * 2));
        assertEq(board.topMarkee(), high, "above-floor stream should overtake the legacy spot");
        int96 expected = int96(int256(board.aggregateRate(high) * factory.percentToBeneficiary() / BPS));
        assertEq(_beneficiaryFlow(), expected, "beneficiary stream should open at 62% once a stream wins");
        _notJailed();
    }

    /// @notice With decay enabled, a sub-floor streamer waits below the (still-high) floor, then takes
    ///         #1 via the permissionless claimTop poke once the floor decays past it — the same decay
    ///         mechanism streaming uses, so grandfathered spots eventually convert to recurring revenue.
    function test_legacyFloor_decaysThenStreamOvertakes() public {
        address L = _migrateInPaidMarkee(0.03 ether, "L");
        assertEq(board.topMarkee(), L);
        uint256 floorMonthly = board.currentLegacyFloor(L) * SECONDS_IN_MONTH;

        board.setLegacyFloorConfig(3, 0, 30 days); // K=3, no grace, 30-day linear decay

        address s = _newMarkee("s", "s");
        _open(_backer("bs"), s, _rate(floorMonthly / 2)); // sub-floor → waits
        assertEq(board.topMarkee(), L, "sub-floor streamer must wait while the floor is high");
        assertEq(_beneficiaryFlow(), int96(0), "no beneficiary stream while legacy still holds");

        vm.warp(block.timestamp + 31 days);
        assertEq(board.currentLegacyFloor(L), 0, "floor should have fully decayed");

        board.claimTop(s);
        assertEq(board.topMarkee(), s, "streamer should take #1 after the legacy floor decays");
        assertGt(_beneficiaryFlow(), int96(0), "beneficiary stream opens once the streamer wins");
        _notJailed();
    }

    /// @notice Migrating several legacy Markees seeds #1 to the highest lump-sum total, regardless of
    ///         registration order.
    function test_legacyFloor_higherTotalSeedsTop() public {
        address small = _migrateInPaidMarkee(0.01 ether, "small");
        assertEq(board.topMarkee(), small, "first migrated markee seeds #1");
        address big = _migrateInPaidMarkee(0.05 ether, "big");
        assertEq(board.topMarkee(), big, "higher-total migrated markee should take #1");
        assertGt(board.legacyFloorRate0(big), board.legacyFloorRate0(small), "floor should scale with total");
        _notJailed();
    }

    // ─── Migration-out (_vacateTopIf + refund wind-down) ────────────────────────

    /// @notice Migrating the current #1 to another strategy must vacate the top (no auto-promotion),
    ///         stop the beneficiary stream, and freeze the settlement accumulator — all without
    ///         jailing the app. The departed Markee's backer can still settle what accrued while #1
    ///         and reclaim its full deposit after closing its own stream.
    function test_migrationOut_topMarkee_vacatesTop() public {
        vm.prank(admin);
        factory.setRevNetEnabled(false);

        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.03 ether);
        address backer = _backer("backerA");
        _open(backer, m, r);
        assertEq(board.topMarkee(), m, "markee should be top");
        assertGt(_beneficiaryFlow(), int96(0), "beneficiary stream should be open");

        vm.warp(block.timestamp + 10 days);
        uint256 pendingBefore = board.pendingSettlement(backer);
        assertGt(pendingBefore, 0, "backer should have accrued while #1");

        address newStrategy = makeAddr("newStrategy");
        board.migratePricingStrategy(m, newStrategy); // board admin == this test contract

        assertEq(board.topMarkee(), address(0), "top not vacated");
        assertEq(board.topRate(), 0, "topRate not cleared");
        assertEq(_beneficiaryFlow(), int96(0), "beneficiary stream not stopped on migration-out");
        assertFalse(board.isMarkeeOnLeaderboard(m), "markee still registered after migration-out");
        assertEq(IMarkee(m).pricingStrategy(), newStrategy, "Markee strategy not switched");
        _notJailed();

        // Accumulator frozen: no further accrual once the Markee leaves #1.
        vm.warp(block.timestamp + 10 days);
        assertApproxEqAbs(board.pendingSettlement(backer), pendingBefore, 1e9, "accrual must freeze after migration-out");

        // The frozen reward is still settleable.
        uint256 balBefore = backer.balance;
        address[] memory arr = new address[](1);
        arr[0] = backer;
        board.settle(arr);
        assertApproxEqAbs(backer.balance - balBefore, pendingBefore, 1e9, "frozen reward not settled");

        // Backer closes its now-unbacked stream (jail-safe) and reclaims its full deposit.
        vm.prank(backer);
        CFA.deleteFlow(ETHX, backer, address(board), "");
        _notJailed();
        uint256 deposit = board.backerDeposit(backer);
        assertEq(deposit, uint256(uint96(r)) * BUFFER_PERIOD, "deposit changed unexpectedly");
        uint256 ethxBefore = IERC20(address(ETHX)).balanceOf(backer);
        vm.prank(backer);
        board.withdrawDeposit();
        assertEq(IERC20(address(ETHX)).balanceOf(backer) - ethxBefore, deposit, "deposit not fully refunded");
    }

    /// @notice Migrating a non-#1 Markee out KEEPS refunding its backers at their full aggregate so they
    ///         stay net-zero while they close lazily (no stranded principal). The refund winds down and
    ///         the per-Markee state is cleared once the last backer closes; the current #1 (and its
    ///         beneficiary stream) is untouched throughout.
    function test_migrationOut_loserMarkee_keepsRefundUntilBackerCloses() public {
        address top = _newMarkee("top", "alpha");
        address loser = _newMarkee("loser", "bravo");
        _open(_backer("topBacker"), top, _rate(0.1 ether));
        address loserBacker = _backer("loserBacker");
        _open(loserBacker, loser, _rate(0.02 ether));
        assertEq(board.topMarkee(), top, "well-funded markee should be top");
        assertEq(board.refundRate(loser), board.aggregateRate(loser), "loser refunded at its aggregate");

        address newStrategy = makeAddr("newStrategy");
        board.migratePricingStrategy(loser, newStrategy);

        // Refund is KEPT at the aggregate so the departing backer keeps netting ~zero until it closes.
        assertEq(board.refundRate(loser), board.aggregateRate(loser), "departing backer must stay refunded");
        assertFalse(board.isMarkeeOnLeaderboard(loser), "loser still registered");
        assertEq(board.topMarkee(), top, "top must be unaffected by a loser leaving");
        assertGt(_beneficiaryFlow(), int96(0), "beneficiary stream must continue");
        vm.warp(block.timestamp + 5 days);
        _notJailed();

        vm.prank(loserBacker);
        CFA.deleteFlow(ETHX, loserBacker, address(board), "");
        _notJailed();
        // Once the last backer closes, the refund winds to 0 and per-Markee state is cleared so the
        // Markee can be cleanly re-registered later.
        assertEq(board.refundRate(loser), 0, "refund not wound down after last backer closed");
        assertEq(address(board.poolOf(loser)), address(0), "pool not cleared after wind-down");
        uint256 deposit = board.backerDeposit(loserBacker);
        uint256 ethxBefore = IERC20(address(ETHX)).balanceOf(loserBacker);
        vm.prank(loserBacker);
        board.withdrawDeposit();
        assertEq(IERC20(address(ETHX)).balanceOf(loserBacker) - ethxBefore, deposit, "deposit not fully refunded");
    }

    // ─── Deposit / buffer accounting reconciliation ─────────────────────────────

    /// @notice The deposit gate is exactly `rate * BUFFER_PERIOD`: one wei short is rejected, the exact
    ///         amount is accepted. Pins the size of the refundable buffer cover a backer must pre-post.
    function test_depositBoundary_exactlyCoversBuffer() public {
        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.02 ether);
        uint256 required = uint256(uint96(r)) * BUFFER_PERIOD;

        address shy = _backer("shy");
        vm.startPrank(shy);
        board.depositBuffer(shy, required - 1);
        GDA.connectPool(board.poolOf(m), "");
        vm.expectRevert();
        CFA.createFlow(ETHX, shy, address(board), r, abi.encode(m));
        vm.stopPrank();

        address exact = _backer("exact");
        vm.startPrank(exact);
        board.depositBuffer(exact, required);
        GDA.connectPool(board.poolOf(m), "");
        CFA.createFlow(ETHX, exact, address(board), r, abi.encode(m));
        vm.stopPrank();
        assertEq(board.backerMarkee(exact), m, "exact-buffer deposit should be accepted");
        _notJailed();
    }

    /// @notice depositBuffer pulls from and credits the explicit `backer`, not msg.sender, so the
    ///         frontend can bundle it into the host.batchCall whose forwarded sender is the host. A
    ///         third-party caller moves only funds the backer itself approved, crediting the backer.
    function test_depositBuffer_creditsExplicitBackerNotCaller() public {
        address bob = _backer("bob");
        uint256 amount = uint256(uint96(_rate(0.02 ether))) * BUFFER_PERIOD;
        uint256 bobBefore = IERC20(address(ETHX)).balanceOf(bob);

        vm.prank(makeAddr("relayer"));
        board.depositBuffer(bob, amount);

        assertEq(board.backerDeposit(bob), amount, "deposit must credit the backer");
        assertEq(board.backerDeposit(makeAddr("relayer")), 0, "caller must not be credited");
        assertEq(bobBefore - IERC20(address(ETHX)).balanceOf(bob), amount, "funds must come from the backer");
    }

    /// @notice The frontend's single-tx open, built from native ETH with no pre-wrap and no pre-approval:
    ///         one payable host.batchCall of wrap → permit → depositBuffer → createFlow. Verifies the
    ///         three things the design hinges on: (1) msg.value routes only to the value-bearing wrap
    ///         (each SIMPLE_FORWARD_CALL forwards the host's whole balance, which the wrap drains to 0,
    ///         so the value-0 depositBuffer forward-call does not revert), (2) depositBuffer credits the
    ///         explicit backer even though the forwarded sender is Superfluid's SimpleForwarder, and
    ///         (3) the buffer allowance is authorized in-batch via EIP-2612 permit, since this Superfluid
    ///         version has no ERC20-approve batch op.
    function test_batchCall_singleTxOpensStream_fromNativeEth() public {
        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.05 ether);
        uint256 buffer = uint256(uint96(r)) * BUFFER_PERIOD;
        uint256 wrapAmount = 1 ether + buffer;

        (address backer, uint256 pk) = makeAddrAndKey("batchBacker");
        vm.deal(backer, wrapAmount);

        ISuperfluid.Operation[] memory ops = new ISuperfluid.Operation[](4);

        ops[0] = ISuperfluid.Operation({
            operationType: uint32(301), // SIMPLE_FORWARD_CALL, carries the whole msg.value
            target: address(ETHX),
            data: abi.encodeWithSignature("upgradeByETHTo(address)", backer)
        });

        {
            uint256 deadline = block.timestamp + 1 hours;
            bytes32 structHash = keccak256(
                abi.encode(
                    PERMIT_TYPEHASH, backer, address(board), buffer, IPermitToken(address(ETHX)).nonces(backer), deadline
                )
            );
            bytes32 digest =
                keccak256(abi.encodePacked("\x19\x01", IPermitToken(address(ETHX)).DOMAIN_SEPARATOR(), structHash));
            (uint8 v, bytes32 sr, bytes32 ss) = vm.sign(pk, digest);
            ops[1] = ISuperfluid.Operation({
                operationType: uint32(301),
                target: address(ETHX),
                data: abi.encodeWithSelector(
                    IPermitToken.permit.selector, backer, address(board), buffer, deadline, v, sr, ss
                )
            });
        }

        ops[2] = ISuperfluid.Operation({
            operationType: uint32(301),
            target: address(board),
            data: abi.encodeWithSelector(StreamingLeaderboard.depositBuffer.selector, backer, buffer)
        });

        {
            address cfa = address(
                ISuperfluid(HOST).getAgreementClass(keccak256("org.superfluid-finance.agreements.ConstantFlowAgreement.v1"))
            );
            bytes memory callData =
                abi.encodeWithSelector(ICFAv1Agreement.createFlow.selector, ETHX, address(board), r, new bytes(0));
            ops[3] = ISuperfluid.Operation({
                operationType: uint32(201), // SUPERFLUID_CALL_AGREEMENT, preserves backer as the flow sender
                target: cfa,
                data: abi.encode(callData, abi.encode(m))
            });
        }

        vm.prank(backer);
        ISuperfluid(HOST).batchCall{value: wrapAmount}(ops);

        assertEq(board.backerDeposit(backer), buffer, "buffer not credited to the explicit backer in-batch");
        assertEq(board.backerMarkee(backer), m, "stream not opened to the markee");
        assertEq(board.aggregateRate(m), uint256(uint96(r)), "aggregate rate mismatch");
        assertEq(board.topMarkee(), m, "first backer's markee should be #1");
        _notJailed();
    }

    /// @notice The frontend's rate change on a live stream: the deposit top-up a raise needs is wrapped
    ///         from native ETH and pulled in the same payable host.batchCall as the updateFlow, so the
    ///         ETHx already funding the stream is never spent on the buffer. Unlike the open batch this
    ///         one carries no userData (onFlowUpdated reads backerMarkee), which this asserts by
    ///         updating through op 201 with an empty user-data field.
    function test_batchCall_raisesRateWithDepositTopUp() public {
        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.02 ether);
        address backer = _backer("backerA");
        _open(backer, m, r);

        int96 rUp = _rate(0.05 ether);
        uint256 required = uint256(uint96(rUp)) * BUFFER_PERIOD;
        uint256 topUp = required - board.backerDeposit(backer);
        vm.deal(backer, topUp);

        vm.prank(backer);
        IERC20(address(ETHX)).approve(address(board), topUp);

        ISuperfluid.Operation[] memory ops = new ISuperfluid.Operation[](3);

        ops[0] = ISuperfluid.Operation({
            operationType: uint32(301),
            target: address(ETHX),
            data: abi.encodeWithSignature("upgradeByETHTo(address)", backer)
        });

        ops[1] = ISuperfluid.Operation({
            operationType: uint32(301),
            target: address(board),
            data: abi.encodeWithSelector(StreamingLeaderboard.depositBuffer.selector, backer, topUp)
        });

        {
            address cfa = address(
                ISuperfluid(HOST).getAgreementClass(keccak256("org.superfluid-finance.agreements.ConstantFlowAgreement.v1"))
            );
            bytes memory callData =
                abi.encodeWithSelector(ICFAv1Agreement.updateFlow.selector, ETHX, address(board), rUp, new bytes(0));
            ops[2] = ISuperfluid.Operation({
                operationType: uint32(201),
                target: cfa,
                data: abi.encode(callData, new bytes(0))
            });
        }

        vm.prank(backer);
        ISuperfluid(HOST).batchCall{value: topUp}(ops);

        assertEq(board.aggregateRate(m), uint256(uint96(rUp)), "rate not raised by the batch");
        assertEq(board.backerDeposit(backer), required, "deposit not topped up to the new buffer");
        assertEq(board.backerMarkee(backer), m, "backer must stay on the same markee");
        _notJailed();
    }

    /// @notice The frontend's "Fund this instead" retarget (buildMoveStreamOps): one payable
    ///         host.batchCall of wrap → depositBuffer(top-up) → deleteFlow → createFlow(userData=new
    ///         markee) → connectPool(new pool). updateFlow cannot retarget — onFlowUpdated ignores
    ///         userData and re-rates backerMarkee[sender] — so the move must delete and re-create.
    ///         Also asserts backerDeposit survives the delete and only the top-up over it is pulled,
    ///         not a second full buffer.
    function test_batchCall_movesStreamToOtherMarkee() public {
        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");
        int96 rOld = _rate(0.02 ether);
        address backer = _backer("mover");
        _open(backer, a, rOld);
        assertEq(board.backerMarkee(backer), a, "precondition: backing a");
        uint256 held = board.backerDeposit(backer);
        assertEq(held, uint256(uint96(rOld)) * BUFFER_PERIOD, "precondition: old buffer held");

        int96 rNew = _rate(0.05 ether);
        uint256 required = uint256(uint96(rNew)) * BUFFER_PERIOD;
        uint256 topUp = required - held;
        uint256 prefund = 0.5 ether;
        vm.deal(backer, topUp + prefund);

        address cfa = address(
            ISuperfluid(HOST).getAgreementClass(keccak256("org.superfluid-finance.agreements.ConstantFlowAgreement.v1"))
        );
        address gda = address(
            ISuperfluid(HOST).getAgreementClass(keccak256("org.superfluid-finance.agreements.GeneralDistributionAgreement.v1"))
        );

        ISuperfluid.Operation[] memory ops = new ISuperfluid.Operation[](5);
        ops[0] = ISuperfluid.Operation({
            operationType: uint32(301),
            target: address(ETHX),
            data: abi.encodeWithSignature("upgradeByETHTo(address)", backer)
        });
        ops[1] = ISuperfluid.Operation({
            operationType: uint32(301),
            target: address(board),
            data: abi.encodeWithSelector(StreamingLeaderboard.depositBuffer.selector, backer, topUp)
        });
        ops[2] = ISuperfluid.Operation({
            operationType: uint32(201),
            target: cfa,
            data: abi.encode(
                abi.encodeWithSelector(ICFAv1Agreement.deleteFlow.selector, ETHX, backer, address(board), new bytes(0)),
                new bytes(0)
            )
        });
        ops[3] = ISuperfluid.Operation({
            operationType: uint32(201),
            target: cfa,
            data: abi.encode(
                abi.encodeWithSelector(ICFAv1Agreement.createFlow.selector, ETHX, address(board), rNew, new bytes(0)),
                abi.encode(b)
            )
        });
        ops[4] = ISuperfluid.Operation({
            operationType: uint32(201),
            target: gda,
            data: abi.encode(
                abi.encodeWithSelector(IGDAv1Agreement.connectPool.selector, board.poolOf(b), new bytes(0)),
                new bytes(0)
            )
        });

        vm.prank(backer);
        ISuperfluid(HOST).batchCall{value: topUp + prefund}(ops);

        assertEq(board.backerMarkee(backer), b, "stream must retarget to b");
        assertEq(board.aggregateRate(a), 0, "a must lose the backer's rate");
        assertEq(board.aggregateRate(b), uint256(uint96(rNew)), "b must carry the new rate");
        assertEq(board.backerDeposit(backer), required, "deposit must be topped up, not doubled");
        assertEq(board.poolOf(a).getUnits(backer), 0, "a's pool units must clear");
        assertEq(board.poolOf(b).getUnits(backer), uint128(uint96(rNew)), "b's pool units must track the new rate");
        assertEq(CFA.getFlowrate(ETHX, backer, address(board)), rNew, "CFA flow must run at the new rate");
        assertEq(board.topMarkee(), b, "b should take the top spot");
        _notJailed();
    }

    /// @notice A decay-driven `claimTop` flip is NOT inside a flow callback, so it cannot lean on
    ///         Superfluid app credit to fund the old top's refund buffer — it must come from the
    ///         contract's deposit reserve. Assert the raised refund flow is actually streaming at the
    ///         Markee's aggregate and the contract stays solvent (available balance ≥ 0).
    function test_claimTop_fundsOldTopRefundBufferFromReserve() public {
        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");
        address backerA = _backer("backerA");
        address backerB = _backer("backerB");
        _open(backerA, a, _rate(0.05 ether)); // A top, not refunded
        _open(backerB, b, _rate(0.03 ether)); // B loser, refunded at its aggregate
        assertEq(board.topMarkee(), a);

        // A decays below B (still stale-top — decay fires no promotion callback).
        vm.prank(backerA);
        CFA.updateFlow(ETHX, backerA, address(board), _rate(0.01 ether), abi.encode(a));
        assertLt(board.aggregateRate(a), board.aggregateRate(b), "A should now be below B");

        board.claimTop(b);
        assertEq(board.topMarkee(), b, "claimTop did not flip");
        _notJailed();

        // A is now a loser: its refund distribute flow must actually be live at its aggregate, which
        // means the contract funded the buffer from reserve (no app credit available outside callbacks).
        assertEq(board.refundRate(a), board.aggregateRate(a), "A refund rate not raised to its aggregate");
        assertApproxEqAbs(
            uint256(uint96(board.poolOf(a).getTotalFlowRate())),
            board.aggregateRate(a),
            2,
            "A refund distribute flow not actually streaming"
        );
        (int256 avail,,,) = ETHX.realtimeBalanceOfNow(address(board));
        assertGe(avail, int256(0), "contract went insolvent funding the refund buffer from reserve");
    }

    /// @notice The core reconciliation: across opens, an auto-flip, and lazy closes in any order, no
    ///         backer's `rate * BUFFER_PERIOD` deposit is ever consumed or stranded — every backer
    ///         reclaims its full deposit after closing, and the app never jails. The 38% RevNet surplus
    ///         on the #1 spot is what keeps the contract's free balance ahead of its outbound buffers.
    function test_deposits_fullyRefundable_afterLifecycle() public {
        vm.prank(admin);
        factory.setRevNetEnabled(false);

        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");
        int96 ra1 = _rate(0.02 ether);
        int96 ra2 = _rate(0.03 ether);
        int96 rb = _rate(0.06 ether);
        address[3] memory backers = [_backer("a1"), _backer("a2"), _backer("b1")];
        int96[3] memory rates = [ra1, ra2, rb];

        _open(backers[0], a, ra1); // A top
        _open(backers[1], a, ra2); // A grows, still top
        _open(backers[2], b, rb); // B overtakes A → auto-flip in the inflow callback
        assertEq(board.topMarkee(), b, "B should be top after overtake");

        vm.warp(block.timestamp + 5 days);

        for (uint256 i = 0; i < 3; i++) {
            address who = backers[i];
            vm.prank(who);
            CFA.deleteFlow(ETHX, who, address(board), "");
            _notJailed();

            uint256 deposit = board.backerDeposit(who);
            assertEq(deposit, uint256(uint96(rates[i])) * BUFFER_PERIOD, "deposit changed unexpectedly");
            uint256 ethxBefore = IERC20(address(ETHX)).balanceOf(who);
            vm.prank(who);
            board.withdrawDeposit();
            assertEq(IERC20(address(ETHX)).balanceOf(who) - ethxBefore, deposit, "deposit not fully refundable");
        }
        _notJailed();
    }

    /// @notice Outbound flow buffers must be funded by backer DEPOSITS, never by the 38% RevNet money
    ///         owed to backers (that ETHx belongs to them and must stay claimable). Prove it the hard
    ///         way: drain every wei of RevNet accrual out of the contract via settle, then show all
    ///         buffers are still funded (app not jailed, beneficiary + loser-refund flows live), the
    ///         contract is solvent on deposits alone (availableBalance ≥ 0), and every deposit is still
    ///         fully refundable. The cushion that makes this hold is the DEPOSIT surplus: the top
    ///         Markee's backers post `rate*BUFFER` but the contract only locks 0.62*rate*BUFFER for the
    ///         beneficiary stream, so deposits alone exceed all outbound buffers by 0.38*topRate*BUFFER.
    function test_buffersDoNotRelyOnRevNetMoney() public {
        vm.prank(admin);
        factory.setRevNetEnabled(false); // settle pays ETH directly → clean, total drain

        address top = _newMarkee("top", "alpha");
        address loser = _newMarkee("loser", "bravo");
        address topBacker = _backer("topBacker");
        address loserBacker = _backer("loserBacker");
        _open(topBacker, top, _rate(0.1 ether));
        _open(loserBacker, loser, _rate(0.04 ether));
        assertEq(board.topMarkee(), top, "well-funded markee should be top");

        vm.warp(block.timestamp + 30 days);

        // Drain ALL RevNet money out of the contract.
        address[] memory all = new address[](2);
        all[0] = topBacker;
        all[1] = loserBacker;
        board.settle(all);
        assertApproxEqAbs(board.pendingSettlement(topBacker), 0, 1e9, "top RevNet not drained");
        assertApproxEqAbs(board.pendingSettlement(loserBacker), 0, 1e9, "loser RevNet not drained");

        // With zero RevNet money left, every buffer must still be funded.
        _notJailed();
        assertGt(_beneficiaryFlow(), int96(0), "beneficiary buffer lost after draining RevNet");
        assertApproxEqAbs(
            uint256(uint96(board.poolOf(loser).getTotalFlowRate())),
            board.aggregateRate(loser),
            2,
            "loser refund buffer lost after draining RevNet"
        );

        // Solvent on deposits alone.
        (int256 avail,,,) = ETHX.realtimeBalanceOfNow(address(board));
        assertGe(avail, int256(0), "contract insolvent on deposits alone after draining RevNet");

        // Every deposit still fully refundable after close.
        address[2] memory backers = [topBacker, loserBacker];
        for (uint256 i = 0; i < 2; i++) {
            address who = backers[i];
            vm.prank(who);
            CFA.deleteFlow(ETHX, who, address(board), "");
            _notJailed();
            uint256 deposit = board.backerDeposit(who);
            uint256 ethxBefore = IERC20(address(ETHX)).balanceOf(who);
            vm.prank(who);
            board.withdrawDeposit();
            assertEq(IERC20(address(ETHX)).balanceOf(who) - ethxBefore, deposit, "deposit not refundable on deposits alone");
        }
    }

    /// @notice Raising a stream rate must require the deposit to cover the NEW rate's buffer — otherwise
    ///         the larger refund/beneficiary buffer would be under-collateralized. A decrease never needs
    ///         a top-up (the existing deposit already covers the smaller rate).
    function test_updateUp_requiresAdditionalDeposit() public {
        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.02 ether);
        address backer = _backer("backerA");
        _open(backer, m, r); // deposits exactly r * BUFFER_PERIOD

        int96 rUp = _rate(0.05 ether);
        vm.prank(backer);
        vm.expectRevert();
        CFA.updateFlow(ETHX, backer, address(board), rUp, "");

        uint256 topUp = uint256(uint96(rUp)) * BUFFER_PERIOD - board.backerDeposit(backer);
        vm.startPrank(backer);
        board.depositBuffer(backer, topUp);
        CFA.updateFlow(ETHX, backer, address(board), rUp, "");
        vm.stopPrank();
        assertEq(board.aggregateRate(m), uint256(uint96(rUp)), "rate not raised after deposit top-up");
        _notJailed();
    }

    /// @notice Changing the beneficiary must close the old outflow (else it streams the contract's ETHx
    ///         to the old beneficiary forever) and open the stream to the new one at the same top rate.
    function test_setBeneficiaryAddress_migratesStream() public {
        address m = _newMarkee("m", "alpha");
        address backer = _backer("backerA");
        _open(backer, m, _rate(0.05 ether));
        int96 oldFlow = _beneficiaryFlow();
        assertGt(oldFlow, int96(0), "beneficiary stream should be open");

        address newBeneficiary = makeAddr("newBeneficiary");
        board.setBeneficiaryAddress(newBeneficiary); // board admin == this test contract

        assertEq(_beneficiaryFlow(), int96(0), "old beneficiary stream not closed");
        assertEq(
            CFA.getFlowrate(ETHX, address(board), newBeneficiary),
            oldFlow,
            "new beneficiary stream not opened at the top rate"
        );
        _notJailed();
    }

    function test_beneficiaryCloseAfterQuietWindow_keepsAccrualAndDeposits() public {
        address other = _backer("other");
        address otherMarkee = _newMarkee("o", "other");
        vm.prank(other);
        board.depositBuffer(other, 0.05 ether);
        _open(other, otherMarkee, _rate(0.02 ether));

        address top = _backer("top");
        address topMarkee = _newMarkee("t", "top");
        _open(top, topMarkee, _rate(0.1 ether));
        assertEq(board.topMarkee(), topMarkee, "top backer should lead");

        vm.warp(block.timestamp + 5 days);
        uint256 pendingBefore = board.pendingSettlement(top);

        vm.prank(beneficiary);
        CFA.deleteFlow(ETHX, address(board), beneficiary, "");
        _notJailed();
        assertEq(board.pendingSettlement(top), pendingBefore, "accrual changed on beneficiary close");

        vm.warp(block.timestamp + 1 days);
        assertApproxEqAbs(
            board.pendingSettlement(top) - pendingBefore, _r(_rate(0.1 ether)) * 1 days, 1e6, "full rate not accrued after close"
        );

        vm.prank(top);
        CFA.deleteFlow(ETHX, top, address(board), "");
        address[] memory backers = new address[](1);
        backers[0] = top;
        board.settle(backers);

        vm.startPrank(other);
        CFA.deleteFlow(ETHX, other, address(board), "");
        board.withdrawDeposit();
        vm.stopPrank();
        assertEq(board.backerDeposit(other), 0, "deposit not returned");
        _notJailed();
    }

    function test_superAppBeneficiary_isNotStreamedTo() public {
        (address appBoard,) = factory.createLeaderboard(admin, "App", "Open Internet", "openinternet");
        assertTrue(ISuperfluid(HOST).isApp(ISuperApp(appBoard)), "beneficiary is not an app");
        board.setBeneficiaryAddress(appBoard);

        address top = _backer("top");
        _open(top, _newMarkee("t", "top"), _rate(0.1 ether));
        _notJailed();
        assertEq(CFA.getFlowrate(ETHX, address(board), appBoard), int96(0), "an app beneficiary was paid");

        board.syncBeneficiaryFlow();
        vm.prank(top);
        CFA.deleteFlow(ETHX, top, address(board), "");
        _notJailed();
        assertEq(CFA.getFlowrate(ETHX, address(board), appBoard), int96(0), "an app beneficiary was paid");
    }

    function test_setBeneficiaryAddress_accruesTheWindowFirst() public {
        address top = _backer("top");
        address m = _newMarkee("t", "top");
        _open(top, m, _rate(0.1 ether));
        vm.warp(block.timestamp + 5 days);

        uint256 pendingBefore = board.pendingSettlement(top);
        board.setBeneficiaryAddress(address(0));
        assertEq(board.pendingSettlement(top), pendingBefore, "accrual changed on beneficiary change");

        vm.warp(block.timestamp + 1 days);
        uint256 pendingMid = board.pendingSettlement(top);
        board.setBeneficiaryAddress(makeAddr("newBeneficiary"));
        assertEq(board.pendingSettlement(top), pendingMid, "accrual changed on beneficiary change");
        _notJailed();
    }

    // ─── Regression tests for the security-review fixes ─────────────────────────

    function _fundApprove(address who, address spender) internal {
        vm.deal(who, 100 ether);
        vm.startPrank(who);
        ISETH(address(ETHX)).upgradeByETH{value: 50 ether}();
        IERC20(address(ETHX)).approve(spender, type(uint256).max);
        vm.stopPrank();
    }

    function _openOn(StreamingLeaderboard bd, address who, address markee, int96 rate) internal {
        uint256 deposit = uint256(uint96(rate)) * BUFFER_PERIOD;
        vm.startPrank(who);
        bd.depositBuffer(who, deposit);
        GDA.connectPool(bd.poolOf(markee), "");
        CFA.createFlow(ETHX, who, address(bd), rate, abi.encode(markee));
        vm.stopPrank();
    }

    /// @notice A backer of a migrated-out Markee that raises its flow must NOT re-promote the departed
    ///         Markee back to #1 (onFlowUpdated guards on isMarkeeOnLeaderboard).
    function test_onFlowUpdated_cannotRepromoteDepartedMarkee() public {
        vm.prank(admin);
        factory.setRevNetEnabled(false);
        address top = _newMarkee("top", "alpha");
        address dep = _newMarkee("dep", "bravo");
        _open(_backer("topBacker"), top, _rate(0.1 ether));
        address depBacker = _backer("depBacker");
        _open(depBacker, dep, _rate(0.02 ether));
        assertEq(board.topMarkee(), top);

        board.migratePricingStrategy(dep, makeAddr("newStrategy"));
        assertFalse(board.isMarkeeOnLeaderboard(dep), "dep should be off the board");

        int96 huge = _rate(1 ether);
        vm.startPrank(depBacker);
        board.depositBuffer(depBacker, uint256(uint96(huge)) * BUFFER_PERIOD);
        CFA.updateFlow(ETHX, depBacker, address(board), huge, abi.encode(dep));
        vm.stopPrank();

        assertEq(board.topMarkee(), top, "departed Markee was re-promoted to #1");
        _notJailed();
    }

    /// @notice Re-registering a Markee that left while backers were still streaming must revert rather
    ///         than reuse stale per-Markee state against a fresh empty pool.
    function test_reRegisterWhileWindingDown_reverts() public {
        address top = _newMarkee("top", "alpha");
        address dep = _newMarkee("dep", "bravo");
        _open(_backer("topBacker"), top, _rate(0.1 ether));
        _open(_backer("depBacker"), dep, _rate(0.02 ether));

        StubStrategy stub = new StubStrategy();
        board.migratePricingStrategy(dep, address(stub));
        stub.repoint(dep, address(board));
        assertEq(IMarkee(dep).pricingStrategy(), address(board));

        address[] memory arr = new address[](1);
        arr[0] = dep;
        vm.expectRevert(StreamingLeaderboard.MarkeeWindingDown.selector);
        board.registerExistingMarkees(arr);
    }

    /// @notice With a drained/critical top backer present, closing one of a loser's several backers
    ///         exercises the positive-rate refund LOWERING in the no-revert termination callback. It must
    ///         stay jail-safe and, while the board itself is solvent, the refund tracks the remaining
    ///         aggregate. (The deferral guard added for the deep-insolvency edge is defense-in-depth: the
    ///         deposit-surplus invariant keeps the board net-positive, so a negative board balance is not
    ///         reachable through normal flows.)
    function test_drainedTop_loserPartialClose_jailSafe() public {
        address top = _newMarkee("top", "alpha");
        address loser = _newMarkee("loser", "bravo");
        address drainedTop = _openThenDrain("topBackerDrained", top, _rate(0.1 ether));
        address l1 = _backer("loserOne");
        address l2 = _backer("loserTwo");
        _open(l1, loser, _rate(0.02 ether));
        _open(l2, loser, _rate(0.02 ether));
        assertEq(board.topMarkee(), top);
        assertEq(board.refundRate(loser), board.aggregateRate(loser), "loser refunded at aggregate");

        vm.warp(block.timestamp + 12 hours);
        assertTrue(_critical(drainedTop), "drained top backer should be critical");

        vm.prank(l1);
        CFA.deleteFlow(ETHX, l1, address(board), "");
        _notJailed();
        assertEq(board.refundRate(loser), board.aggregateRate(loser), "refund should track the remaining aggregate");
    }

    /// @notice Lowering percentToBeneficiary after a long accrual window must NOT retroactively
    ///         over-credit backers (accrual tracks the actual beneficiary outflow, not the live percent),
    ///         so settle stays solvent.
    function test_percentChange_noRetroactiveOverCredit() public {
        vm.prank(admin);
        factory.setRevNetEnabled(false);
        address m = _newMarkee("m", "alpha");
        address backer = _backer("pctBacker");
        _open(backer, m, _rate(0.1 ether));
        vm.warp(block.timestamp + 30 days);

        uint256 pendingBefore = board.pendingSettlement(backer);
        assertGt(pendingBefore, 0, "nothing accrued");

        vm.prank(admin);
        factory.setPercentToBeneficiary(3000); // lower the beneficiary share

        uint256 pendingAfter = board.pendingSettlement(backer);
        assertApproxEqAbs(pendingAfter, pendingBefore, 1e9, "percent change retroactively re-priced accrual");

        uint256 balBefore = backer.balance;
        address[] memory arr = new address[](1);
        arr[0] = backer;
        board.settle(arr);
        assertApproxEqAbs(backer.balance - balBefore, pendingBefore, 1e9, "settle paid the wrong amount");
        assertFalse(_critical(address(board)), "settle over-downgraded and made the contract insolvent");
        _notJailed();
    }

    /// @notice One recipient that rejects ETH must not brick a settle batch: its amount is re-wrapped and
    ///         its claimable restored, leaving the contract solvent and unjailed.
    function test_settle_isolatesRevertingRecipient() public {
        vm.prank(admin);
        factory.setRevNetEnabled(false);
        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.05 ether);

        BadBacker bad = new BadBacker();
        vm.deal(address(this), 100 ether);
        bad.setup{value: 50 ether}(CFA, GDA, ETHX, board, m, r, uint256(uint96(r)) * BUFFER_PERIOD);
        assertEq(board.backerMarkee(address(bad)), m, "bad backer not opened");

        vm.warp(block.timestamp + 20 days);
        assertGt(board.pendingSettlement(address(bad)), 0, "bad backer should have accrued");

        uint256 ethxBoardBefore = IERC20(address(ETHX)).balanceOf(address(board));
        address[] memory arr = new address[](1);
        arr[0] = address(bad);
        board.settle(arr);

        assertGt(board.claimable(address(bad)), 0, "claimable not restored after the failed send");
        assertApproxEqAbs(
            IERC20(address(ETHX)).balanceOf(address(board)), ethxBoardBefore, 1e9, "ETHx not re-wrapped"
        );
        _notJailed();
    }

    /// @notice A leaderboard with no beneficiary credits backers the full inflow (nothing is stranded),
    ///         and settle pays it out without going insolvent.
    function test_zeroBeneficiary_creditsBackersFully() public {
        vm.prank(admin);
        factory.setRevNetEnabled(false);
        (address b2,) = factory.createLeaderboard(address(0), "No Beneficiary", "Open Internet", "openinternet");
        StreamingLeaderboard nb = StreamingLeaderboard(payable(b2));

        address creator = makeAddr("nbCreator");
        vm.prank(creator);
        address m = nb.createMarkee("m", "alpha");

        address backer = makeAddr("nbBacker");
        _fundApprove(backer, address(nb));
        int96 r = _rate(0.05 ether);
        _openOn(nb, backer, m, r);
        assertEq(nb.topMarkee(), m);

        vm.warp(block.timestamp + 30 days);
        uint256 pending = nb.pendingSettlement(backer);
        uint256 expectedFull = uint256(uint96(r)) * 30 days;
        assertApproxEqRel(pending, expectedFull, 5e16, "no-beneficiary backer not credited the full inflow");

        uint256 balBefore = backer.balance;
        address[] memory arr = new address[](1);
        arr[0] = backer;
        nb.settle(arr);
        assertApproxEqAbs(backer.balance - balBefore, pending, 1e12, "backer not paid ~full");
        assertFalse(_critical(address(nb)), "no-beneficiary board went insolvent on settle");
    }

    /// @notice createLeaderboard records the board's platform on-chain, and empty platform fields revert.
    function test_createLeaderboard_platformTagging() public {
        (string memory platformName, string memory platformId) = factory.boardPlatform(address(board));
        assertEq(platformId, "openinternet");
        assertEq(platformName, "Open Internet");

        (address gh,) = factory.createLeaderboard(beneficiary, "Repo Board", "GitHub", "github");
        (platformName, platformId) = factory.boardPlatform(gh);
        assertEq(platformId, "github");
        assertEq(platformName, "GitHub");

        vm.expectRevert(StreamingLeaderboardFactory.EmptyPlatformName.selector);
        factory.createLeaderboard(beneficiary, "X", "", "github");

        vm.expectRevert(StreamingLeaderboardFactory.EmptyPlatformId.selector);
        factory.createLeaderboard(beneficiary, "X", "GitHub", "");

        string memory tooLong = string(new bytes(32));
        vm.expectRevert(StreamingLeaderboardFactory.PlatformTagTooLong.selector);
        factory.createLeaderboard(beneficiary, "X", tooLong, "github");
    }

    /// @notice The factory admin can correct a board's platform tags; non-admins, unknown boards,
    ///         and empty fields revert.
    function test_setBoardPlatform() public {
        vm.prank(admin);
        factory.setBoardPlatform(address(board), "OpenInternet", "open-internet");
        (string memory platformName, string memory platformId) = factory.boardPlatform(address(board));
        assertEq(platformName, "OpenInternet");
        assertEq(platformId, "open-internet");

        vm.expectRevert(StreamingLeaderboardFactory.OnlyFactoryAdmin.selector);
        factory.setBoardPlatform(address(board), "X", "x");

        vm.startPrank(admin);
        vm.expectRevert(StreamingLeaderboardFactory.NotFactoryLeaderboard.selector);
        factory.setBoardPlatform(makeAddr("notABoard"), "X", "x");
        vm.expectRevert(StreamingLeaderboardFactory.EmptyPlatformName.selector);
        factory.setBoardPlatform(address(board), "", "x");
        vm.expectRevert(StreamingLeaderboardFactory.EmptyPlatformId.selector);
        factory.setBoardPlatform(address(board), "X", "");
        vm.expectRevert(StreamingLeaderboardFactory.PlatformTagTooLong.selector);
        factory.setBoardPlatform(address(board), "X", string(new bytes(32)));
        vm.stopPrank();
    }

    /// @notice The constructor runs the same implementation checks as the setter. A board carries HOST
    ///         and ETHX as bytecode immutables every clone inherits, so a factory deployed against a
    ///         mismatched implementation would look healthy and then reject every stream, after it has
    ///         already consumed its one-time Superfluid registration grant.
    function test_constructor_validatesImplementations() public {
        address codeless = address(uint160(uint256(keccak256("ctor-codeless-probe"))));
        assertEq(codeless.code.length, 0, "probe address unexpectedly has code");
        address wrongHost = address(new BoardImplStub(address(0xdead), address(ETHX)));
        address wrongToken = address(new BoardImplStub(HOST, address(0xbeef)));
        address unlockedMarkee = address(new UnlockedMarkeeStub());

        vm.expectRevert(StreamingLeaderboardFactory.ImplementationNotContract.selector);
        _deployFactory(codeless, markeeImplementation);
        vm.expectRevert(StreamingLeaderboardFactory.ImplementationNotContract.selector);
        _deployFactory(boardImplementation, codeless);

        vm.expectRevert(StreamingLeaderboardFactory.ImplementationHostMismatch.selector);
        _deployFactory(wrongHost, markeeImplementation);
        vm.expectRevert(StreamingLeaderboardFactory.ImplementationTokenMismatch.selector);
        _deployFactory(wrongToken, markeeImplementation);
        vm.expectRevert(StreamingLeaderboardFactory.MarkeeImplementationNotLocked.selector);
        _deployFactory(boardImplementation, unlockedMarkee);
    }

    /// @notice The constructor emits both implementation events from address(0), so an indexer replaying
    ///         them can attribute boards created before the first admin swap to the right implementation.
    function test_constructor_emitsGenesisImplementationEvents() public {
        vm.expectEmit(true, true, false, false);
        emit StreamingLeaderboardFactory.LeaderboardImplementationChanged(address(0), boardImplementation);
        vm.expectEmit(true, true, false, false);
        emit StreamingLeaderboardFactory.MarkeeImplementationChanged(address(0), markeeImplementation);
        _deployFactory(boardImplementation, markeeImplementation);
    }

    /// @notice The setter shares the constructor's checks, so an admin swap cannot install a board wired
    ///         to a different host or SuperToken either, and leaves both slots untouched when it reverts.
    function test_setImplementations_rejectsMismatchedWiring() public {
        address oldBoardImpl = factory.leaderboardImplementation();
        address oldMarkeeImpl = factory.markeeImplementation();
        address wrongHost = address(new BoardImplStub(address(0xdead), address(ETHX)));
        address wrongToken = address(new BoardImplStub(HOST, address(0xbeef)));
        address unlockedMarkee = address(new UnlockedMarkeeStub());

        vm.startPrank(admin);
        vm.expectRevert(StreamingLeaderboardFactory.ImplementationHostMismatch.selector);
        factory.setImplementations(wrongHost, oldMarkeeImpl);
        vm.expectRevert(StreamingLeaderboardFactory.ImplementationTokenMismatch.selector);
        factory.setImplementations(wrongToken, oldMarkeeImpl);
        vm.expectRevert(StreamingLeaderboardFactory.MarkeeImplementationNotLocked.selector);
        factory.setImplementations(oldBoardImpl, unlockedMarkee);
        vm.stopPrank();

        assertEq(factory.leaderboardImplementation(), oldBoardImpl, "board impl moved on a reverted call");
        assertEq(factory.markeeImplementation(), oldMarkeeImpl, "markee impl moved on a reverted call");
    }

    /// @notice A large limit means "the rest" and must return the tail, not panic on offset + limit.
    function test_getLeaderboards_largeLimitAtOffset() public {
        factory.createLeaderboard(beneficiary, "Board Two", "Open Internet", "openinternet");
        assertEq(factory.leaderboardCount(), 2, "expected two boards");

        address[] memory tail = factory.getLeaderboards(1, type(uint256).max);
        assertEq(tail.length, 1, "tail not returned");
        assertEq(tail[0], factory.leaderboards(1), "wrong board in tail");
        assertEq(factory.getLeaderboards(2, type(uint256).max).length, 0, "past-the-end not empty");

        address[] memory boardMarkees = board.getMarkees(0, type(uint256).max);
        assertEq(boardMarkees.length, board.markeeCount(), "board pagination truncated");
    }

    /// @notice The pair setter retargets FUTURE clones only. Existing boards and Markees stay on the
    ///         implementation baked into their EIP-1167 bytecode.
    function test_setImplementations_bothSides() public {
        address oldBoardImpl = factory.leaderboardImplementation();
        address oldMarkeeImpl = factory.markeeImplementation();
        assertEq(_implOf(address(board)), oldBoardImpl, "seed board not on old impl");

        address newBoardImpl = address(new StreamingLeaderboard(ISuperfluid(HOST), ETHX, address(this)));
        address newMarkeeImpl = address(new Markee());
        address codeless = address(uint160(uint256(keccak256("markee-codeless-probe"))));
        assertEq(codeless.code.length, 0, "probe address unexpectedly has code");

        vm.expectRevert(StreamingLeaderboardFactory.OnlyFactoryAdmin.selector);
        factory.setImplementations(newBoardImpl, newMarkeeImpl);

        vm.startPrank(admin);
        vm.expectRevert(StreamingLeaderboardFactory.ImplementationNotContract.selector);
        factory.setImplementations(codeless, newMarkeeImpl);
        vm.expectRevert(StreamingLeaderboardFactory.ImplementationNotContract.selector);
        factory.setImplementations(address(0), newMarkeeImpl);
        vm.expectRevert(StreamingLeaderboardFactory.ImplementationNotContract.selector);
        factory.setImplementations(newBoardImpl, codeless);
        vm.expectRevert(StreamingLeaderboardFactory.ImplementationNotContract.selector);
        factory.setImplementations(newBoardImpl, address(0));
        assertEq(factory.leaderboardImplementation(), oldBoardImpl, "board impl moved on a reverted call");
        assertEq(factory.markeeImplementation(), oldMarkeeImpl, "markee impl moved on a reverted call");

        vm.expectEmit(true, true, false, false, address(factory));
        emit StreamingLeaderboardFactory.LeaderboardImplementationChanged(oldBoardImpl, newBoardImpl);
        vm.expectEmit(true, true, false, false, address(factory));
        emit StreamingLeaderboardFactory.MarkeeImplementationChanged(oldMarkeeImpl, newMarkeeImpl);
        factory.setImplementations(newBoardImpl, newMarkeeImpl);
        vm.stopPrank();

        assertEq(factory.leaderboardImplementation(), newBoardImpl, "board impl not updated");
        assertEq(factory.markeeImplementation(), newMarkeeImpl, "markee impl not updated");

        (address b2, address s2) =
            factory.createLeaderboard(beneficiary, "Board Two", "Open Internet", "openinternet");
        assertEq(_implOf(b2), newBoardImpl, "new board not on new impl");
        assertEq(_implOf(s2), newMarkeeImpl, "new seed markee not on new impl");
        assertTrue(ISuperfluid(HOST).isApp(ISuperApp(b2)), "new board not registered as app");
        _notJailed(b2);

        assertEq(_implOf(address(board)), oldBoardImpl, "existing board was retargeted");
        assertEq(_implOf(seedMarkee), oldMarkeeImpl, "existing markee was retargeted");
        _notJailed();
    }

    /// @notice Moving only the board side: pass the Markee side's current value. The Markee slot is left
    ///         untouched and emits nothing.
    function test_setImplementations_boardOnly() public {
        address oldMarkeeImpl = factory.markeeImplementation();
        address newBoardImpl = address(new StreamingLeaderboard(ISuperfluid(HOST), ETHX, address(this)));

        vm.recordLogs();
        vm.prank(admin);
        factory.setImplementations(newBoardImpl, oldMarkeeImpl);
        (uint256 boardEvents, uint256 markeeEvents) = _countImplementationEvents();
        assertEq(boardEvents, 1, "board event not emitted once");
        assertEq(markeeEvents, 0, "markee event emitted for an unchanged slot");

        assertEq(factory.leaderboardImplementation(), newBoardImpl, "board impl not updated");
        assertEq(factory.markeeImplementation(), oldMarkeeImpl, "markee impl moved");

        (address b2, address s2) =
            factory.createLeaderboard(beneficiary, "Board Two", "Open Internet", "openinternet");
        assertEq(_implOf(b2), newBoardImpl, "new board not on new impl");
        assertEq(_implOf(s2), oldMarkeeImpl, "new seed markee should still be the old impl");
        _notJailed(b2);
    }

    /// @notice Moving only the Markee side. Pinning is per BOARD, not per Markee: a board created before
    ///         the swap keeps minting the old Markee implementation for the rest of its life.
    function test_setImplementations_markeeOnly() public {
        address oldBoardImpl = factory.leaderboardImplementation();
        address oldMarkeeImpl = factory.markeeImplementation();
        address newMarkeeImpl = address(new Markee());

        vm.recordLogs();
        vm.prank(admin);
        factory.setImplementations(oldBoardImpl, newMarkeeImpl);
        (uint256 boardEvents, uint256 markeeEvents) = _countImplementationEvents();
        assertEq(boardEvents, 0, "board event emitted for an unchanged slot");
        assertEq(markeeEvents, 1, "markee event not emitted once");

        assertEq(factory.leaderboardImplementation(), oldBoardImpl, "board impl moved");
        assertEq(factory.markeeImplementation(), newMarkeeImpl, "markee impl not updated");

        assertEq(board.markeeImplementation(), oldMarkeeImpl, "existing board snapshot moved");
        assertEq(_implOf(_newMarkee("after swap", "post")), oldMarkeeImpl, "existing board minted the new impl");

        (address b2, address s2) =
            factory.createLeaderboard(beneficiary, "Board Two", "Open Internet", "openinternet");
        assertEq(_implOf(b2), oldBoardImpl, "new board should still be the old impl");
        assertEq(_implOf(s2), newMarkeeImpl, "new board did not pick up the new markee impl");
        _notJailed(b2);
    }


    /// @notice The Markee owner can reassign free-edit ownership through the board; non-owners cannot.
    function test_transferMarkeeOwnership() public {
        address m = _newMarkee("m", "alpha");
        address owner0 = IMarkee(m).owner();
        address newOwner = makeAddr("newOwner");

        vm.prank(owner0);
        board.transferMarkeeOwnership(m, newOwner);
        assertEq(IMarkee(m).owner(), newOwner, "ownership not transferred");

        vm.expectRevert(StreamingLeaderboard.OnlyMarkeeOwner.selector);
        board.transferMarkeeOwnership(m, makeAddr("x"));
    }

    /// @notice Pagination past the end returns an empty array instead of reverting on underflow.
    function test_pagination_offsetPastEnd_returnsEmpty() public {
        address[] memory empty = board.getMarkees(board.markeeCount() + 5, 10);
        assertEq(empty.length, 0, "getMarkees past end should be empty");
        address[] memory empty2 = factory.getLeaderboards(100, 10);
        assertEq(empty2.length, 0, "getLeaderboards past end should be empty");
    }

    // ─── getTopMarkees (effective-rate ranking view) ────────────────────────────

    /// @notice getTopMarkees orders Markees by descending effective rate (not registration order),
    ///         returns each one's effectiveRate as the second array, slots #1 == the enforced topMarkee,
    ///         and clamps a limit above the registry size to the full count.
    function test_getTopMarkees_ranksByEffectiveRate() public {
        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");
        address c = _newMarkee("c", "charlie");
        _open(_backer("backerA"), a, _rate(0.02 ether));
        _open(_backer("backerB"), b, _rate(0.01 ether));
        _open(_backer("backerC"), c, _rate(0.03 ether)); // highest → auto-flips to #1
        assertEq(board.topMarkee(), c, "C should be the enforced top");

        (address[] memory top, uint256[] memory rates) = board.getTopMarkees(3);
        assertEq(top[0], c, "slot 0 should be the highest rate (C)");
        assertEq(top[1], a, "slot 1 should be the middle rate (A)");
        assertEq(top[2], b, "slot 2 should be the lowest backed rate (B)");
        assertGt(rates[0], rates[1], "rates not descending (0 vs 1)");
        assertGt(rates[1], rates[2], "rates not descending (1 vs 2)");
        assertEq(rates[0], board.effectiveRate(c), "rate[0] != C effectiveRate");
        assertEq(rates[1], board.effectiveRate(a), "rate[1] != A effectiveRate");
        assertEq(rates[2], board.effectiveRate(b), "rate[2] != B effectiveRate");

        (address[] memory one,) = board.getTopMarkees(1);
        assertEq(one.length, 1, "limit 1 should return a single entry");
        assertEq(one[0], board.topMarkee(), "getTopMarkees(1) #1 must equal the enforced topMarkee");

        (address[] memory all,) = board.getTopMarkees(1000);
        assertEq(all.length, board.markeeCount(), "an over-large limit must clamp to markeeCount");
        _notJailed();
    }

    /// @notice The view recomputes effective rates live, so after a decay/demotion it already ranks the
    ///         rightful winner #1 while the enforced `topMarkee` is still the stale incumbent. Once the
    ///         permissionless claimTop poke heals the lag, the view's #1 and the enforced #1 agree.
    function test_getTopMarkees_reflectsLiveRanking_beforeClaimTopHeals() public {
        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");
        address backerA = _backer("backerA");
        _open(backerA, a, _rate(0.03 ether)); // A top
        _open(_backer("backerB"), b, _rate(0.02 ether)); // B below A
        assertEq(board.topMarkee(), a);

        // A drops below B; the decay direction fires no promotion, so the enforced top stays stale.
        vm.prank(backerA);
        CFA.updateFlow(ETHX, backerA, address(board), _rate(0.005 ether), abi.encode(a));
        assertEq(board.topMarkee(), a, "enforced top should still be the stale A");

        (address[] memory top, uint256[] memory rates) = board.getTopMarkees(2);
        assertEq(top[0], b, "live ranking should already put B first before the poke");
        assertEq(top[1], a, "A should rank second after dropping below B");
        assertGt(rates[0], rates[1], "rates not descending");
        assertEq(rates[0], board.effectiveRate(b), "rate[0] != B effectiveRate");

        board.claimTop(b);
        assertEq(board.topMarkee(), b, "claimTop did not flip");
        (address[] memory healed,) = board.getTopMarkees(1);
        assertEq(healed[0], board.topMarkee(), "view #1 must equal enforced #1 after claimTop");
        _notJailed();
    }

    /// @notice A migrated lump-sum Markee with no stream is ranked by its grandfather floor, and the
    ///         second array reports that floor (its effectiveRate), matching the on-chain seeded #1.
    function test_getTopMarkees_ranksMigratedMarkeeByLegacyFloor() public {
        address L = _migrateInPaidMarkee(0.03 ether, "L"); // holds #1 by its floor, zero inflow

        (address[] memory top, uint256[] memory rates) = board.getTopMarkees(1);
        assertEq(top[0], L, "migrated lump-sum Markee should top the view by its floor");
        assertEq(top[0], board.topMarkee(), "view #1 must equal the seeded on-chain #1");
        assertEq(rates[0], board.currentLegacyFloor(L), "view rate for a floor-held spot must equal its floor");
        assertGt(rates[0], 0, "floor-held #1 must have a positive effective rate");
        _notJailed();
    }

    // ─── v1.3 ABI-compat reads (minimumPrice / totalLeaderboardFunds) ────────────

    /// @notice minimumPrice() is the streaming board's monthly participation floor: it aliases
    ///         minimumMonthlyRate and tracks it across an admin update.
    function test_minimumPrice_aliasesMonthlyRate() public {
        assertEq(board.minimumPrice(), board.minimumMonthlyRate(), "minimumPrice must alias minimumMonthlyRate");
        uint256 newRate = 0.01 ether;
        board.setMinimumMonthlyRate(newRate); // board admin == this test contract
        assertEq(board.minimumPrice(), newRate, "minimumPrice must track minimumMonthlyRate after update");
    }

    /// @notice totalLeaderboardFunds() sums each Markee's carried-over lump-sum total: migrated Markees
    ///         keep their historical funds, natively-created streaming Markees contribute zero.
    function test_totalLeaderboardFunds_sumsCarriedOverTotals() public {
        address a = _migrateInPaidMarkee(0.03 ether, "a");
        address b = _migrateInPaidMarkee(0.05 ether, "b");
        address native = _newMarkee("n", "native"); // streaming-only, never took a lump-sum payment

        assertGt(IMarkee(a).totalFundsAdded(), 0, "migrated Markee should carry its lump-sum total");
        assertEq(IMarkee(native).totalFundsAdded(), 0, "native streaming Markee should carry zero funds");

        uint256 expected =
            IMarkee(a).totalFundsAdded() + IMarkee(b).totalFundsAdded() + IMarkee(native).totalFundsAdded();
        assertEq(board.totalLeaderboardFunds(), expected, "totalLeaderboardFunds != sum of carried-over totals");
        _notJailed();
    }

    // ─── Review fixes: min rate on update, surplus withdrawal, fee path, locks ──

    /// @notice The minimum monthly rate gates updates like creates: a backer cannot enter at the
    ///         floor and then drop to a dust rate while keeping its board presence.
    function test_updateFlow_belowMinimumRate_reverts() public {
        address m = _newMarkee("m", "alpha");
        address backer = _backer("backerA");
        _open(backer, m, _rate(0.01 ether));

        vm.prank(backer);
        vm.expectRevert();
        CFA.updateFlow(ETHX, backer, address(board), _rate(0.0001 ether), "");

        vm.prank(backer);
        CFA.updateFlow(ETHX, backer, address(board), _rate(0.005 ether), "");
        assertEq(board.aggregateRate(m), _r(_rate(0.005 ether)), "above-minimum update should apply");
        _notJailed();
    }

    /// @notice Deposit beyond the live stream's `rate * BUFFER_PERIOD` cover is withdrawable while
    ///         streaming, so a third party inflating the deposit off a standing allowance (depositBuffer
    ///         is permissionless) cannot lock the backer's funds. The required cover stays locked.
    function test_withdrawDeposit_surplusWhileStreaming() public {
        address m = _newMarkee("m", "alpha");
        int96 r = _rate(0.02 ether);
        address backer = _backer("backerA");
        _open(backer, m, r); // deposits exactly r * BUFFER_PERIOD
        uint256 required = uint256(uint96(r)) * BUFFER_PERIOD;

        vm.prank(makeAddr("griefer"));
        board.depositBuffer(backer, 1 ether); // spends the backer's standing allowance

        uint256 ethxBefore = IERC20(address(ETHX)).balanceOf(backer);
        vm.prank(backer);
        board.withdrawDeposit();
        assertEq(IERC20(address(ETHX)).balanceOf(backer) - ethxBefore, 1 ether, "surplus not withdrawn");
        assertEq(board.backerDeposit(backer), required, "required buffer cover must stay locked");
        assertEq(CFA.getFlowrate(ETHX, backer, address(board)), r, "stream must stay live");

        vm.prank(backer);
        vm.expectRevert(StreamingLeaderboard.NothingToWithdraw.selector);
        board.withdrawDeposit();

        vm.prank(backer);
        CFA.deleteFlow(ETHX, backer, address(board), "");
        vm.prank(backer);
        board.withdrawDeposit();
        assertEq(board.backerDeposit(backer), 0, "full deposit must be reclaimable after close");
        _notJailed();
    }

    /// @notice A loser backer that never connected its pool gets its refund only as an unclaimed pool
    ///         balance, so its own account drains and it CAN be liquidated despite the net-zero refund
    ///         design. The termination callback must lower the refund and stay jail-safe.
    function test_liquidation_disconnectedLoserBacker_jailSafe() public {
        address top = _newMarkee("top", "alpha");
        address loser = _newMarkee("loser", "bravo");
        _open(_backer("topBacker"), top, _rate(0.1 ether));
        address connected = _backer("connectedLoser");
        _open(connected, loser, _rate(0.02 ether));

        int96 r = _rate(0.02 ether);
        address drained = _backer("drainedLoser");
        vm.startPrank(drained);
        board.depositBuffer(drained, uint256(uint96(r)) * BUFFER_PERIOD);
        CFA.createFlow(ETHX, drained, address(board), r, abi.encode(loser)); // never connects the pool
        IERC20(address(ETHX)).transfer(address(0xdEaD), IERC20(address(ETHX)).balanceOf(drained));
        vm.stopPrank();
        assertEq(board.refundRate(loser), board.aggregateRate(loser), "loser refunded at its aggregate");

        vm.warp(block.timestamp + 6 hours);
        assertTrue(_critical(drained), "disconnected drained loser should be liquidatable");
        assertFalse(_critical(connected), "connected loser backer must stay solvent");

        _liquidate(drained);

        _notJailed();
        assertEq(board.backerMarkee(drained), address(0), "liquidated backer not cleared");
        assertEq(board.aggregateRate(loser), _r(_rate(0.02 ether)), "aggregate should drop to the survivor");
        assertEq(board.refundRate(loser), board.aggregateRate(loser), "refund should track the remaining aggregate");
        assertEq(board.topMarkee(), top, "top must be unaffected");
    }

    /// @notice With a platform fee receiver configured, settle takes feePct of each backer's RevNet
    ///         bucket, aggregates it into one pay() to the receiver (PlatformFeeSettled), and pays the
    ///         remainder per backer; at 10000 bps the whole bucket is fee (buyerAmount == 0 branch).
    function test_settle_platformFee_viaRevNet() public {
        address feeReceiver = makeAddr("feeReceiver");
        vm.prank(admin);
        factory.setPlatformFeeReceiver(feeReceiver);

        address m = _newMarkee("m", "alpha");
        address backer = _backer("backerA");
        _open(backer, m, _rate(0.05 ether));
        vm.warp(block.timestamp + 20 days);

        uint256 pending = board.pendingSettlement(backer);
        assertGt(pending, 0, "nothing accrued");
        uint256 expectedFee = pending * factory.percentToPlatformFeeReceiver() / BPS;

        address[] memory arr = new address[](1);
        arr[0] = backer;
        vm.expectEmit(true, false, false, true, address(board));
        emit StreamingLeaderboard.PlatformFeeSettled(feeReceiver, expectedFee);
        board.settle(arr);
        assertEq(board.claimable(backer), 0, "claimable not cleared");

        vm.prank(admin);
        factory.setPercentToPlatformFeeReceiver(10000);
        vm.warp(block.timestamp + 10 days);
        uint256 pending2 = board.pendingSettlement(backer);
        assertGt(pending2, 0, "nothing accrued for the full-fee round");
        vm.expectEmit(true, false, false, true, address(board));
        emit StreamingLeaderboard.PlatformFeeSettled(feeReceiver, pending2);
        board.settle(arr);
        assertApproxEqAbs(board.pendingSettlement(backer), 0, 1e9, "not settled at full fee");
        _notJailed();
    }

    /// @notice A reverting aggregated platform-fee pay must NOT brick the settle batch: the backers'
    ///         own pays land, the fee is re-wrapped and credited to the fee receiver's claimable, and
    ///         it is recoverable via settle([feeReceiver]) once the terminal is healthy again.
    function test_settle_feePayFailure_doesNotBrickBatch() public {
        address feeReceiver = makeAddr("feeReceiver");
        SelectiveRevertTerminal mock = new SelectiveRevertTerminal(feeReceiver);
        vm.startPrank(admin);
        factory.setPlatformFeeReceiver(feeReceiver);
        factory.setRevNetTerminal(address(mock));
        vm.stopPrank();

        address m = _newMarkee("m", "alpha");
        address backer = _backer("backerA");
        _open(backer, m, _rate(0.05 ether));
        vm.warp(block.timestamp + 20 days);

        uint256 pending = board.pendingSettlement(backer);
        assertGt(pending, 0, "nothing accrued");
        uint256 expectedFee = pending * factory.percentToPlatformFeeReceiver() / BPS;

        address[] memory arr = new address[](1);
        arr[0] = backer;
        board.settle(arr);

        assertEq(board.claimable(backer), 0, "backer settlement must land despite the fee-pay failure");
        assertEq(board.claimable(feeReceiver), expectedFee, "failed fee must be credited as claimable");
        _notJailed();

        // Recovery: point back at the live terminal and settle the fee receiver's credited claim.
        vm.prank(admin);
        factory.setRevNetTerminal(REVNET_TERMINAL);
        arr[0] = feeReceiver;
        board.settle(arr);
        assertEq(board.claimable(feeReceiver), 0, "credited fee not recoverable via settle");
        _notJailed();
    }

    /// @notice The directly-deployed implementations are locked: no one can initialize them and take
    ///         their admin/owner slots (clones are unaffected, their storage starts fresh).
    function test_implementations_cannotBeInitialized() public {
        StreamingLeaderboard impl = StreamingLeaderboard(payable(factory.leaderboardImplementation()));
        vm.expectRevert(StreamingLeaderboard.AlreadyInitialized.selector);
        impl.initialize(admin, beneficiary, "x", address(1), 0, 1, 1, admin);

        address markeeImpl = factory.markeeImplementation();
        vm.expectRevert("Already initialized");
        IMarkee(markeeImpl).initialize(admin, address(this), "m", "n", 0);
    }

    /// @notice Fuzzed lifecycle: two backers at arbitrary rates open on two Markees, time passes, both
    ///         close in either order. Invariants: the app never jails, aggregates return to zero, and
    ///         every deposit is fully refundable.
    /// forge-config: default.fuzz.runs = 12
    function testFuzz_lifecycle_invariants(uint256 monthly1, uint256 monthly2, bool secondClosesFirst)
        public
    {
        monthly1 = bound(monthly1, 0.002 ether, 5 ether);
        monthly2 = bound(monthly2, 0.002 ether, 5 ether);
        address a = _newMarkee("a", "alpha");
        address b = _newMarkee("b", "bravo");
        int96 r1 = _rate(monthly1);
        int96 r2 = _rate(monthly2);
        address b1 = _backer("fuzzB1");
        address b2 = _backer("fuzzB2");
        _open(b1, a, r1);
        _open(b2, b, r2);
        assertEq(board.aggregateRate(a), _r(r1), "aggregate A != backer rate");
        assertEq(board.aggregateRate(b), _r(r2), "aggregate B != backer rate");

        vm.warp(block.timestamp + 3 days);

        address first = secondClosesFirst ? b2 : b1;
        address second = secondClosesFirst ? b1 : b2;
        vm.prank(first);
        CFA.deleteFlow(ETHX, first, address(board), "");
        _notJailed();
        vm.prank(second);
        CFA.deleteFlow(ETHX, second, address(board), "");
        _notJailed();

        assertEq(board.aggregateRate(a), 0, "aggregate A not cleared");
        assertEq(board.aggregateRate(b), 0, "aggregate B not cleared");

        address[2] memory who = [b1, b2];
        int96[2] memory rr = [r1, r2];
        for (uint256 i = 0; i < 2; i++) {
            uint256 deposit = board.backerDeposit(who[i]);
            assertEq(deposit, _r(rr[i]) * BUFFER_PERIOD, "deposit changed unexpectedly");
            uint256 balBefore = IERC20(address(ETHX)).balanceOf(who[i]);
            vm.prank(who[i]);
            board.withdrawDeposit();
            assertEq(IERC20(address(ETHX)).balanceOf(who[i]) - balBefore, deposit, "deposit not refundable");
        }
    }

    // ─── streaming-1.2.0: create + stream in one wallet batch, refund-pool autoconnect ───────────

    address internal constant SL_GDA_AGREEMENT = 0xfE6c87BE05feDB2059d2EC41bA0A09826C9FD7aa;

    function _connected(address markee, address who) internal view returns (bool) {
        return GDA.isMemberConnected(board.poolOf(markee), who);
    }

    function _ethxIncludingStreamDeposit(address account) internal view returns (int256) {
        (int256 available, uint256 deposit, uint256 owed,) = ETHX.realtimeBalanceOfNow(account);
        return available + int256(deposit) - int256(owed);
    }

    function test_createMarkeeAndStream_wrapsAllValue_andKeepsCallerAsOwnerAndSender() public {
        address backer = makeAddr("nativeBacker");
        int96 r = _rate(0.02 ether);
        uint256 buffer = uint256(uint96(r)) * BUFFER_PERIOD;
        uint256 value = 1 ether;
        vm.deal(backer, value);
        vm.startPrank(backer);
        IERC20(address(ETHX)).approve(address(board), buffer);
        CFA.updateFlowOperatorPermissions(ETHX, address(board), 1, r);
        address m = board.createMarkeeAndStream{value: value}("mine", "alpha", r);
        vm.stopPrank();

        assertEq(IMarkee(m).owner(), backer);
        assertEq(board.backerMarkee(backer), m);
        assertEq(CFA.getFlowrate(ETHX, backer, address(board)), r);
        assertEq(board.backerDeposit(backer), buffer);
        assertEq(_ethxIncludingStreamDeposit(backer), int256(value - buffer));
        assertEq(backer.balance, 0);
        assertEq(address(board).balance, 0);
        assertEq(board.poolOf(m).admin(), address(board));
        assertTrue(_connected(m, backer));
        (, int96 remaining) = CFA.getFlowOperatorPermissions(ETHX, backer, address(board));
        assertEq(remaining, 0, "the exact flow-rate allowance must be consumed");
        _notJailed();
    }

    function test_createMarkeeAndStream_zeroValue_reusesExistingETHxAndDeposit() public {
        address backer = _backer("heldDepositBacker");
        int96 r = _rate(0.02 ether);
        uint256 buffer = uint256(uint96(r)) * BUFFER_PERIOD;
        vm.startPrank(backer);
        board.depositBuffer(backer, buffer * 2);
        IERC20(address(ETHX)).approve(address(board), 0);
        CFA.updateFlowOperatorPermissions(ETHX, address(board), 1, r);
        int256 before = _ethxIncludingStreamDeposit(backer);
        address m = board.createMarkeeAndStream("mine", "alpha", r);
        vm.stopPrank();
        assertEq(board.backerMarkee(backer), m);
        assertEq(board.backerDeposit(backer), buffer * 2);
        assertEq(_ethxIncludingStreamDeposit(backer), before, "must not pull another buffer");
        _notJailed();
    }

    function test_createMarkeeAndStream_pullsOnlyDepositShortfall() public {
        address backer = _backer("partialDepositBacker");
        int96 r = _rate(0.02 ether);
        uint256 buffer = uint256(uint96(r)) * BUFFER_PERIOD;
        vm.startPrank(backer);
        board.depositBuffer(backer, buffer / 2);
        IERC20(address(ETHX)).approve(address(board), buffer - buffer / 2);
        CFA.updateFlowOperatorPermissions(ETHX, address(board), 1, r);
        int256 before = _ethxIncludingStreamDeposit(backer);
        board.createMarkeeAndStream("mine", "alpha", r);
        vm.stopPrank();
        assertEq(board.backerDeposit(backer), buffer);
        assertEq(before - _ethxIncludingStreamDeposit(backer), int256(buffer - buffer / 2));
    }

    function test_createMarkeeAndStream_tokenApprovalAloneCannotOpenStream_andRollsBackAll() public {
        address backer = makeAddr("noFlowPermission");
        vm.deal(backer, 1 ether);
        uint256 count = board.markeeCount();
        int96 r = _rate(0.02 ether);
        vm.startPrank(backer);
        IERC20(address(ETHX)).approve(address(board), type(uint256).max);
        vm.expectRevert();
        board.createMarkeeAndStream{value: 1 ether}("mine", "alpha", r);
        vm.stopPrank();
        assertEq(board.markeeCount(), count, "failed stream must not leave an orphan Markee");
        assertEq(backer.balance, 1 ether, "failed stream must refund msg.value");
        assertEq(IERC20(address(ETHX)).balanceOf(backer), 0);
        assertEq(board.backerDeposit(backer), 0);
        _notJailed();
    }

    function test_createMarkeeAndStream_insufficientOperatorAllowance_rollsBack() public {
        address backer = _backer("lowFlowAllowance");
        int96 r = _rate(0.02 ether);
        vm.startPrank(backer);
        CFA.updateFlowOperatorPermissions(ETHX, address(board), 1, r - 1);
        uint256 count = board.markeeCount();
        vm.expectRevert();
        board.createMarkeeAndStream("mine", "alpha", r);
        vm.stopPrank();
        assertEq(board.markeeCount(), count);
        assertEq(board.backerDeposit(backer), 0);
    }

    function test_createMarkeeAndStream_missingTokenApproval_rollsBack() public {
        address backer = _backer("noTokenApproval");
        int96 r = _rate(0.02 ether);
        vm.startPrank(backer);
        IERC20(address(ETHX)).approve(address(board), 0);
        CFA.updateFlowOperatorPermissions(ETHX, address(board), 1, r);
        uint256 count = board.markeeCount();
        vm.expectRevert();
        board.createMarkeeAndStream("mine", "alpha", r);
        vm.stopPrank();
        assertEq(board.markeeCount(), count);
    }

    function test_createMarkeeAndStream_cannotSpendAnotherBackersPermissions() public {
        address victim = _backer("permittedVictim");
        int96 r = _rate(0.02 ether);
        vm.prank(victim);
        CFA.updateFlowOperatorPermissions(ETHX, address(board), 1, r);
        uint256 balance = IERC20(address(ETHX)).balanceOf(victim);
        vm.prank(makeAddr("attacker"));
        vm.expectRevert();
        board.createMarkeeAndStream("mine", "alpha", r);
        assertEq(IERC20(address(ETHX)).balanceOf(victim), balance);
        assertEq(CFA.getFlowrate(ETHX, victim, address(board)), 0);
    }

    function test_createMarkeeAndStream_existingStream_rollsBackNewMarkee() public {
        address backer = _backer("existingStream");
        int96 r = _rate(0.02 ether);
        vm.startPrank(backer);
        CFA.updateFlowOperatorPermissions(ETHX, address(board), 1, r * 2);
        address m = board.createMarkeeAndStream("first", "alpha", r);
        uint256 count = board.markeeCount();
        vm.expectRevert();
        board.createMarkeeAndStream("duplicate", "beta", r);
        vm.stopPrank();
        assertEq(board.markeeCount(), count);
        assertEq(board.backerMarkee(backer), m);
        assertEq(CFA.getFlowrate(ETHX, backer, address(board)), r);
    }

    function test_createMarkeeAndStream_nonPositiveRate_reverts() public {
        vm.expectRevert(StreamingLeaderboard.BelowMinimumRate.selector);
        board.createMarkeeAndStream("mine", "alpha", 0);
        vm.expectRevert(StreamingLeaderboard.BelowMinimumRate.selector);
        board.createMarkeeAndStream("mine", "alpha", -1);
    }

    function test_emptyUserData_stillRevertsAfterStandaloneCreate() public {
        address backer = _backer("untaggedBacker");
        int96 r = _rate(0.02 ether);
        vm.startPrank(backer);
        board.createMarkee("mine", "alpha");
        board.depositBuffer(backer, uint256(uint96(r)) * BUFFER_PERIOD);
        vm.expectRevert();
        CFA.createFlow(ETHX, backer, address(board), r, "");
        vm.stopPrank();
        assertEq(CFA.getFlowrate(ETHX, backer, address(board)), 0);
    }

    /// @notice createMarkee connects the creator to the new refund pool, so a creator streaming to its
    ///         own Markee needs no connectPool op (and no pool address) in its transaction.
    function test_createMarkee_autoConnectsCreatorToRefundPool() public {
        address creator = makeAddr("autoConnectCreator");
        vm.prank(creator);
        address m = board.createMarkee("mine", "alpha");
        assertTrue(_connected(m, creator), "creator not auto-connected to the refund pool");
    }

    /// @notice A creator who opted out of autoconnect can still create; it just is not connected.
    function test_createMarkee_autoConnect_respectsOptOut() public {
        address creator = makeAddr("optOutCreator");
        vm.startPrank(creator);
        IGDAConnectPermission(SL_GDA_AGREEMENT).setConnectPermission(false);
        address m = board.createMarkee("mine", "alpha");
        vm.stopPrank();

        assertTrue(board.isMarkeeOnLeaderboard(m), "createMarkee must still succeed");
        assertFalse(_connected(m, creator), "opted-out creator must not be connected");
    }

    /// @notice With every autoconnect slot taken, createMarkee still succeeds unconnected, a stream to
    ///         it still opens, and the creator can connect itself afterwards.
    function test_createMarkee_autoConnect_noFreeSlot_stillWorks() public {
        address backer = _backer("fullSlotsBacker");
        vm.startPrank(backer);
        for (uint256 i = 0; i < 4; i++) {
            board.createMarkee(string.concat("filler", vm.toString(i)), "f");
        }
        address m = board.createMarkee("target", "alpha");
        assertFalse(_connected(m, backer), "no autoconnect slot should be left");

        int96 r = _rate(0.02 ether);
        board.depositBuffer(backer, uint256(uint96(r)) * BUFFER_PERIOD);
        CFA.createFlow(ETHX, backer, address(board), r, abi.encode(m));
        assertEq(board.backerMarkee(backer), m, "stream must open without a free slot");

        GDA.connectPool(board.poolOf(m), "");
        vm.stopPrank();
        assertTrue(_connected(m, backer), "creator can still connect itself");
        _notJailed();
    }

    /// @notice Backing someone else's Markee does not connect the backer: that flow keeps its explicit
    ///         connectPool op, since the pool address is known there.
    function test_streamToOthersMarkee_doesNotAutoConnect() public {
        address m = _newMarkee("theirs", "alpha");
        address backer = _backer("otherBacker");
        int96 r = _rate(0.02 ether);
        vm.startPrank(backer);
        board.depositBuffer(backer, uint256(uint96(r)) * BUFFER_PERIOD);
        CFA.createFlow(ETHX, backer, address(board), r, abi.encode(m));
        vm.stopPrank();
        assertFalse(_connected(m, backer), "only creators are auto-connected");
    }

    /// @notice A wallet batch approves the deposit, grants bounded CFA creation permission, then
    ///         calls createMarkeeAndStream. No Markee or refund-pool address is needed in advance.
    function test_smartAccountBatch_createsAndStreamsInOneTransaction() public {
        BatchAccount account = new BatchAccount();
        int96 r = _rate(0.05 ether);
        uint256 buffer = uint256(uint96(r)) * BUFFER_PERIOD;
        uint256 wrapAmount = 1 ether + buffer;
        vm.deal(address(account), wrapAmount);

        BatchAccount.Call[] memory calls = _createAndStreamCalls(board, r, buffer, wrapAmount, "batched");
        account.execute(calls);

        address m = board.backerMarkee(address(account));
        assertTrue(board.isMarkeeOnLeaderboard(m), "markee not created");
        assertEq(IMarkee(m).owner(), address(account), "account must own its markee");
        assertEq(board.aggregateRate(m), uint256(uint96(r)), "stream not opened to the new markee");
        assertEq(board.backerDeposit(address(account)), buffer, "deposit not credited");
        assertTrue(_connected(m, address(account)), "account not connected to its refund pool");
        assertEq(board.topMarkee(), m, "first backed markee should be #1");
        _notJailed();
    }

    function _createAndStreamCalls(
        StreamingLeaderboard bd,
        int96 r,
        uint256 buffer,
        uint256 wrapAmount,
        string memory message
    ) internal view returns (BatchAccount.Call[] memory calls) {
        calls = new BatchAccount.Call[](3);
        calls[0] = BatchAccount.Call(address(ETHX), 0, abi.encodeCall(IERC20.approve, (address(bd), buffer)));
        calls[1] = BatchAccount.Call(address(CFA), 0,
            abi.encodeCall(ICFAForwarder.updateFlowOperatorPermissions, (ETHX, address(bd), 1, r)));
        calls[2] = BatchAccount.Call(address(bd), wrapAmount,
            abi.encodeCall(StreamingLeaderboard.createMarkeeAndStream, (message, "", r)));
    }
}

/// @dev Repoints a Markee back to a board it was migrated away from (only the current strategy may).
contract StubStrategy {
    function repoint(address markee, address newStrategy) external {
        IMarkee(markee).setPricingStrategy(newStrategy);
    }
}

/// @dev A Juicebox-terminal stand-in that accepts every pay() except ones for a single blocked
///      beneficiary, to exercise settle's aggregated platform-fee isolation.
contract SelectiveRevertTerminal {
    address public immutable blockedBeneficiary;

    constructor(address blocked) {
        blockedBeneficiary = blocked;
    }

    function pay(uint256, address, uint256, address beneficiary, uint256, string calldata, bytes calldata)
        external
        payable
        returns (uint256)
    {
        require(beneficiary != blockedBeneficiary, "fee receiver blocked");
        return 0;
    }
}

/// @dev A board implementation exposing only the Superfluid wiring the factory validates, so a
///      host/token mismatch is testable: a real StreamingLeaderboard cannot be built against a fake
///      host, its CFASuperAppBase constructor calls into the host for the GDA agreement class.
contract BoardImplStub {
    address public immutable HOST;
    address immutable acceptedToken;

    constructor(address host_, address acceptedToken_) {
        HOST = host_;
        acceptedToken = acceptedToken_;
    }

    function isAcceptedSuperToken(address token) external view returns (bool) {
        return token == acceptedToken;
    }
}

/// @dev A Markee implementation that never locked itself in its constructor.
contract UnlockedMarkeeStub {
    bool public initialized;
}

/// @dev A backer contract that rejects ETH on receive, to exercise settle's per-backer isolation.
contract BadBacker {
    function setup(
        ICFAForwarder cfa,
        IGDAForwarder gda,
        ISuperToken ethx,
        StreamingLeaderboard board,
        address markee,
        int96 rate,
        uint256 deposit
    ) external payable {
        ISETH(address(ethx)).upgradeByETH{value: msg.value}();
        IERC20(address(ethx)).approve(address(board), type(uint256).max);
        board.depositBuffer(address(this), deposit);
        gda.connectPool(board.poolOf(markee), "");
        cfa.createFlow(ethx, address(this), address(board), rate, abi.encode(markee));
    }

    receive() external payable {
        revert("BadBacker rejects ETH");
    }
}

/// @dev A minimal smart account: runs its calls in order and reverts them all if one fails, like a
///      Safe executing an EIP-5792 batch through MultiSendCallOnly.
contract BatchAccount {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    function execute(Call[] calldata calls) external {
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory ret) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) {
                assembly {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }
    }

    receive() external payable {}
}
