// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.23;

import { Test } from "forge-std/Test.sol";
import { ISuperfluid, ISuperToken } from
    "@superfluid-finance/ethereum-contracts/contracts/interfaces/superfluid/ISuperfluid.sol";
import { ISuperApp } from "@superfluid-finance/ethereum-contracts/contracts/interfaces/superfluid/ISuperApp.sol";
import { ISuperfluidPool } from
    "@superfluid-finance/ethereum-contracts/contracts/interfaces/agreements/gdav1/ISuperfluidPool.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import { StreamingLeaderboard } from "../contracts/v1.3/streaming/StreamingLeaderboard.sol";
import { StreamingBoardBeacon } from "../contracts/upgrade/StreamingBoardBeacon.sol";
import { BatchAccount, ICFAv1Agreement, ICFAForwarder, IGDAForwarder, IMarkee } from "./StreamingLeaderboard.t.sol";

/// @notice Dry-runs the streaming-1.2.0 beacon upgrade against the live Base streaming beacon, then a
///         smart-account create + stream batch on a live board. Checks the upgrade keeps every board's
///         state and its already-created Markees, and that the one-transaction purchase works there.
/// Run: BASE_RPC_URL=<base-rpc> forge test --match-contract StreamingBatchCreateUpgradeForkTest -vvv
contract StreamingBatchCreateUpgradeForkTest is Test {
    address constant HOST = 0x4C073B3baB6d8826b8C5b229f3cfdC1eC6E47E74;
    ISuperToken constant ETHX = ISuperToken(0x46fd5cfB4c12D87acD3a13e92BAa53240C661D93);
    ICFAForwarder constant CFA = ICFAForwarder(0xcfA132E353cB4E398080B9700609bb008eceB125);
    IGDAForwarder constant GDA = IGDAForwarder(0x6DA13Bde224A05a288748d857b9e7DDEffd1dE08);

    StreamingBoardBeacon constant BEACON = StreamingBoardBeacon(0x1359f5AaC7c9f939f5b418815Aa1cfbE66f86F1b);
    /// The streaming migrator baked into the live implementation as its MIGRATOR immutable.
    address constant MIGRATOR = 0xF714A057cf44E0371A9B6C766FF5A140595C5aE4;
    /// A live beacon-backed board, and a Markee created on it on 2026-12-01 that was never streamed to.
    StreamingLeaderboard constant BOARD = StreamingLeaderboard(payable(0xBc912ba87e4f96ae36f1557E037b19170FcD0C8a));
    address constant UNBACKED_MARKEE = 0xDdC2Bd05456519148bE0CFFCe2FA2DEcA8400C5c;

    uint256 constant DEFAULT_FORK_BLOCK = 65322000;
    uint256 constant SECONDS_IN_MONTH = 2628000;
    uint256 constant BUFFER_PERIOD = 14400;

    struct Snapshot {
        address admin;
        address beneficiary;
        address topMarkee;
        uint256 topRate;
        uint256 markeeCount;
        uint256 minimumMonthlyRate;
        uint256 maxMessageLength;
        address unbackedPool;
        bool unbackedOnBoard;
        address unbackedOwner;
    }

    function setUp() public {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), vm.envOr("FORK_BLOCK", DEFAULT_FORK_BLOCK));
    }

    function _snapshot() internal view returns (Snapshot memory s) {
        s.admin = BOARD.admin();
        s.beneficiary = BOARD.beneficiaryAddress();
        s.topMarkee = BOARD.topMarkee();
        s.topRate = BOARD.topRate();
        s.markeeCount = BOARD.markeeCount();
        s.minimumMonthlyRate = BOARD.minimumMonthlyRate();
        s.maxMessageLength = BOARD.maxMessageLength();
        s.unbackedPool = address(BOARD.poolOf(UNBACKED_MARKEE));
        s.unbackedOnBoard = BOARD.isMarkeeOnLeaderboard(UNBACKED_MARKEE);
        s.unbackedOwner = IMarkee(UNBACKED_MARKEE).owner();
    }

    function _upgrade() internal {
        address next = address(new StreamingLeaderboard(ISuperfluid(HOST), ETHX, MIGRATOR));
        address coop = BEACON.admin();
        vm.prank(coop);
        BEACON.scheduleUpgrade(next);
        vm.warp(block.timestamp + BEACON.UPGRADE_DELAY());
        BEACON.executeUpgrade();
        assertEq(BEACON.implementation(), next, "beacon not upgraded");
    }

    function test_liveUpgrade_preservesBoardState() public {
        assertEq(BOARD.VERSION(), "streaming-1.1.0", "fork is not on the expected live version");
        Snapshot memory before = _snapshot();
        _upgrade();
        Snapshot memory after_ = _snapshot();

        assertEq(BOARD.VERSION(), "streaming-1.2.0", "board does not run the new implementation");
        assertEq(after_.admin, before.admin, "admin changed");
        assertEq(after_.beneficiary, before.beneficiary, "beneficiary changed");
        assertEq(after_.topMarkee, before.topMarkee, "top markee changed");
        assertEq(after_.topRate, before.topRate, "top rate changed");
        assertEq(after_.markeeCount, before.markeeCount, "markee count changed");
        assertEq(after_.minimumMonthlyRate, before.minimumMonthlyRate, "minimum rate changed");
        assertEq(after_.maxMessageLength, before.maxMessageLength, "max message length changed");
        assertEq(after_.unbackedPool, before.unbackedPool, "existing markee's pool changed");
        assertTrue(after_.unbackedOnBoard, "existing markee dropped from the board");
        assertEq(after_.unbackedOwner, before.unbackedOwner, "existing markee's owner changed");
        assertEq(BOARD.pendingCreatedMarkee(before.unbackedOwner), address(0), "new slot must start empty");
        assertFalse(ISuperfluid(HOST).isAppJailed(ISuperApp(address(BOARD))), "board jailed");
    }

    /// @notice The purchase that failed from a 4-of-8 Safe, as one smart-account transaction after the upgrade.
    function test_liveUpgrade_smartAccountCreatesAndStreamsInOneTransaction() public {
        _upgrade();
        BatchAccount account = new BatchAccount();
        int96 r = _rateAtLeast(BOARD.minimumMonthlyRate());
        uint256 buffer = uint256(uint96(r)) * BUFFER_PERIOD;
        uint256 wrapAmount = 0.05 ether + buffer;
        vm.deal(address(account), wrapAmount);

        account.execute(_createAndStreamCalls(address(account), r, buffer, wrapAmount));

        address m = BOARD.backerMarkee(address(account));
        assertTrue(BOARD.isMarkeeOnLeaderboard(m), "markee not created");
        assertEq(IMarkee(m).owner(), address(account), "account must own its markee");
        assertEq(BOARD.aggregateRate(m), uint256(uint96(r)), "stream not opened to the new markee");
        assertEq(BOARD.backerDeposit(address(account)), buffer, "deposit not credited");
        assertTrue(GDA.isMemberConnected(BOARD.poolOf(m), address(account)), "not connected to refund pool");
        assertFalse(ISuperfluid(HOST).isAppJailed(ISuperApp(address(BOARD))), "board jailed");
    }

    /// @notice The existing explicit flow (userData = markee, explicit connectPool) still works after the
    ///         upgrade, here backing the Markee that was created but never streamed to.
    function test_liveUpgrade_explicitStreamToExistingMarkeeStillWorks() public {
        _upgrade();
        address backer = makeAddr("liveBacker");
        int96 r = _rateAtLeast(BOARD.minimumMonthlyRate());
        uint256 buffer = uint256(uint96(r)) * BUFFER_PERIOD;
        vm.deal(backer, 1 ether);

        vm.startPrank(backer);
        (bool ok,) = address(ETHX).call{value: 0.5 ether}(abi.encodeWithSignature("upgradeByETH()"));
        assertTrue(ok, "wrap failed");
        IERC20(address(ETHX)).approve(address(BOARD), buffer);
        BOARD.depositBuffer(backer, buffer);
        GDA.connectPool(BOARD.poolOf(UNBACKED_MARKEE), "");
        CFA.createFlow(ETHX, backer, address(BOARD), r, abi.encode(UNBACKED_MARKEE));
        vm.stopPrank();

        assertEq(BOARD.backerMarkee(backer), UNBACKED_MARKEE, "stream did not back the existing markee");
        assertFalse(ISuperfluid(HOST).isAppJailed(ISuperApp(address(BOARD))), "board jailed");
    }

    function _rateAtLeast(uint256 monthlyMin) internal pure returns (int96) {
        uint256 monthly = monthlyMin == 0 ? 0.001 ether : monthlyMin * 2;
        return int96(int256(monthly / SECONDS_IN_MONTH));
    }

    function _createAndStreamCalls(address account, int96 r, uint256 buffer, uint256 wrapAmount)
        internal
        view
        returns (BatchAccount.Call[] memory calls)
    {
        ISuperfluid.Operation[] memory ops = new ISuperfluid.Operation[](3);
        ops[0] = ISuperfluid.Operation({
            operationType: uint32(301),
            target: address(ETHX),
            data: abi.encodeWithSignature("upgradeByETHTo(address)", account)
        });
        ops[1] = ISuperfluid.Operation({
            operationType: uint32(301),
            target: address(BOARD),
            data: abi.encodeWithSelector(StreamingLeaderboard.depositBuffer.selector, account, buffer)
        });
        address cfa = address(
            ISuperfluid(HOST).getAgreementClass(keccak256("org.superfluid-finance.agreements.ConstantFlowAgreement.v1"))
        );
        ops[2] = ISuperfluid.Operation({
            operationType: uint32(201),
            target: cfa,
            data: abi.encode(
                abi.encodeWithSelector(ICFAv1Agreement.createFlow.selector, ETHX, address(BOARD), r, new bytes(0)),
                new bytes(0)
            )
        });

        calls = new BatchAccount.Call[](3);
        calls[0] = BatchAccount.Call(address(BOARD), 0, abi.encodeCall(StreamingLeaderboard.createMarkee, ("live batch", "")));
        calls[1] = BatchAccount.Call(address(ETHX), 0, abi.encodeCall(IERC20.approve, (address(BOARD), buffer)));
        calls[2] = BatchAccount.Call(HOST, wrapAmount, abi.encodeCall(ISuperfluid.batchCall, (ops)));
    }
}
