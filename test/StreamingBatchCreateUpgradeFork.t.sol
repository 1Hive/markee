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

interface ISafeProxyFactory {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce) external returns (address);
}

interface ISafe {
    function setup(
        address[] calldata owners,
        uint256 threshold,
        address to,
        bytes calldata data,
        address fallbackHandler,
        address paymentToken,
        uint256 payment,
        address payable paymentReceiver
    ) external;
    function nonce() external view returns (uint256);
    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 _nonce
    ) external view returns (bytes32);
    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes memory signatures
    ) external payable returns (bool);
}

interface IMultiSend {
    function multiSend(bytes memory transactions) external payable;
}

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


    // ─── A real Safe v1.4.1 without EIP-5792: one proposal delegatecalling Safe's MultiSend ─────

    address constant SAFE_L2_141 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    ISafeProxyFactory constant SAFE_FACTORY_141 = ISafeProxyFactory(0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67);
    address constant SAFE_FALLBACK_141 = 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99;
    /// Safe's canonical MultiSend v1.4.1 (reverts unless delegatecalled).
    address constant MULTI_SEND_141 = 0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526;

    function _newSafe(address owner) internal returns (ISafe safe) {
        address[] memory owners = new address[](1);
        owners[0] = owner;
        bytes memory init = abi.encodeCall(
            ISafe.setup, (owners, 1, address(0), "", SAFE_FALLBACK_141, address(0), 0, payable(address(0)))
        );
        safe = ISafe(SAFE_FACTORY_141.createProxyWithNonce(SAFE_L2_141, init, uint256(keccak256("markee-test"))));
    }

    function _packMultiSend(BatchAccount.Call[] memory calls) internal pure returns (bytes memory packed) {
        for (uint256 i = 0; i < calls.length; i++) {
            packed = abi.encodePacked(
                packed, uint8(0), calls[i].to, calls[i].value, uint256(calls[i].data.length), calls[i].data
            );
        }
    }

    function _signSafeTx(ISafe safe, uint256 ownerKey, address to, bytes memory data, uint8 operation)
        internal
        view
        returns (bytes memory)
    {
        bytes32 txHash =
            safe.getTransactionHash(to, 0, data, operation, 0, 0, 0, address(0), address(0), safe.nonce());
        (uint8 v, bytes32 r, bytes32 sig) = vm.sign(ownerKey, txHash);
        return abi.encodePacked(r, sig, v);
    }

    function _execAsSafe(ISafe safe, uint256 ownerKey, address to, bytes memory data, uint8 operation)
        internal
        returns (bool)
    {
        bytes memory sigs = _signSafeTx(safe, ownerKey, to, data, operation);
        return safe.execTransaction(to, 0, data, operation, 0, 0, 0, address(0), payable(address(0)), sigs);
    }

    /// @notice The Rabby + Safe fallback: createMarkee, approve and the stream batch packed into one
    ///         Safe transaction that delegatecalls MultiSend, so every inner call comes from the Safe.
    function test_liveUpgrade_safeProposalViaMultiSendDelegatecall() public {
        _upgrade();
        (address owner, uint256 ownerKey) = makeAddrAndKey("safeOwner");
        ISafe safe = _newSafe(owner);
        int96 r = _rateAtLeast(BOARD.minimumMonthlyRate());
        uint256 buffer = uint256(uint96(r)) * BUFFER_PERIOD;
        uint256 wrapAmount = 0.05 ether + buffer;
        vm.deal(address(safe), wrapAmount);

        bytes memory data = abi.encodeCall(
            IMultiSend.multiSend, (_packMultiSend(_createAndStreamCalls(address(safe), r, buffer, wrapAmount)))
        );
        assertTrue(_execAsSafe(safe, ownerKey, MULTI_SEND_141, data, 1), "safe transaction failed");

        address m = BOARD.backerMarkee(address(safe));
        assertTrue(BOARD.isMarkeeOnLeaderboard(m), "markee not created");
        assertEq(IMarkee(m).owner(), address(safe), "the Safe must own its markee");
        assertEq(BOARD.aggregateRate(m), uint256(uint96(r)), "stream not opened to the new markee");
        assertEq(BOARD.backerDeposit(address(safe)), buffer, "deposit not credited to the Safe");
        assertTrue(GDA.isMemberConnected(BOARD.poolOf(m), address(safe)), "Safe not connected to refund pool");
        assertFalse(ISuperfluid(HOST).isAppJailed(ISuperApp(address(BOARD))), "board jailed");
    }

    /// @notice A wallet that drops `operation` sends a plain CALL to MultiSend, which reverts as a whole:
    ///         nothing runs from MultiSend's own address and nothing leaves the Safe.
    function test_liveUpgrade_multiSendCalledWithoutDelegatecallRevertsWholly() public {
        _upgrade();
        (address owner, uint256 ownerKey) = makeAddrAndKey("safeOwner");
        ISafe safe = _newSafe(owner);
        int96 r = _rateAtLeast(BOARD.minimumMonthlyRate());
        uint256 buffer = uint256(uint96(r)) * BUFFER_PERIOD;
        uint256 wrapAmount = 0.05 ether + buffer;
        vm.deal(address(safe), wrapAmount);
        uint256 countBefore = BOARD.markeeCount();

        bytes memory data = abi.encodeCall(
            IMultiSend.multiSend, (_packMultiSend(_createAndStreamCalls(address(safe), r, buffer, wrapAmount)))
        );
        // Safe 1.4.1 execTransaction with safeTxGas 0 and gasPrice 0 reverts GS013 when the inner call fails.
        bytes memory sigs = _signSafeTx(safe, ownerKey, MULTI_SEND_141, data, 0);
        vm.expectRevert(bytes("GS013"));
        safe.execTransaction(MULTI_SEND_141, 0, data, 0, 0, 0, 0, address(0), payable(address(0)), sigs);

        assertEq(BOARD.markeeCount(), countBefore, "no markee may be created");
        assertEq(address(safe).balance, wrapAmount, "no ETH may leave the Safe");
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
