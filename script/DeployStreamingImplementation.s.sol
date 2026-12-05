// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.23;

import { Script } from "forge-std/Script.sol";
import { console2 } from "forge-std/console2.sol";
import { ISuperfluid, ISuperToken } from
    "@superfluid-finance/ethereum-contracts/contracts/interfaces/superfluid/ISuperfluid.sol";

import { StreamingLeaderboard } from "../contracts/v1.3/streaming/StreamingLeaderboard.sol";
import { StreamingBoardBeacon } from "../contracts/upgrade/StreamingBoardBeacon.sol";

/// @notice Deploys a StreamingLeaderboard implementation for a beacon upgrade. It only deploys: the Coop
///         Safe (the beacon admin) then calls scheduleUpgrade(implementation) on the streaming beacon,
///         and anyone calls executeUpgrade() once UPGRADE_DELAY (2 days) has passed. Every streaming
///         board, existing and future, routes through that beacon.
///
///   forge build --force && forge build --sizes | grep StreamingLeaderboard
///   forge script script/DeployStreamingImplementation.s.sol --rpc-url base --account <deployer> --broadcast
///
/// Build with --force first: foundry.toml compiles this contract with fewer optimizer runs to fit
/// EIP-170, and Forge's cache does not always rebuild when compiler settings change, so a stale
/// artifact can be over the size limit (the broadcast then fails with CreateContractSizeLimit).
///
/// Before scheduling: verify the deployed code, that VERSION is the expected one, and that the frontend
/// release mapping that VERSION (lib/strategy.ts) is already live; an unknown VERSION is refused by the
/// SDK snapshot API.
/// Also mark createMarkeeAndStream as pausable on the existing beacon with setPausable(selector, true).
/// Its CFA callback is already pausable, so a live paused board still rejects the purchase atomically.
contract DeployStreamingImplementation is Script {
    address constant HOST = 0x4C073B3baB6d8826b8C5b229f3cfdC1eC6E47E74;
    address constant ETHX = 0x46fd5cfB4c12D87acD3a13e92BAa53240C661D93;
    /// The streaming migrator held as an immutable by the current live implementation.
    address constant MIGRATOR = 0xF714A057cf44E0371A9B6C766FF5A140595C5aE4;
    StreamingBoardBeacon constant BEACON = StreamingBoardBeacon(0x1359f5AaC7c9f939f5b418815Aa1cfbE66f86F1b);

    function run() external returns (StreamingLeaderboard implementation) {
        vm.startBroadcast();
        implementation = new StreamingLeaderboard(ISuperfluid(HOST), ISuperToken(ETHX), MIGRATOR);
        vm.stopBroadcast();

        console2.log("StreamingLeaderboard implementation:", address(implementation));
        console2.log("VERSION:", implementation.VERSION());
        console2.log("Current beacon implementation:", BEACON.implementation());
        console2.log("Beacon admin (schedules the upgrade):", BEACON.admin());
    }
}
