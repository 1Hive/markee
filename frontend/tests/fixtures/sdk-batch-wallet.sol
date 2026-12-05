// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;
// Fork-only stand-in for an atomic wallet. Never deployed to a live network.
contract SDKBatchWallet {
    struct Call { address to; uint256 value; bytes data; }
    function execute(Call[] calldata calls) external {
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory result) = calls[i].to.call{value:calls[i].value}(calls[i].data);
            if (!ok) assembly { revert(add(result,32),mload(result)) }
        }
    }
    receive() external payable {}
}
