// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice The part of Pyth Entropy v2 Clashy uses. Base mainnet: 0x6E7D74FA7d5c90FEF9F0512987605a6d546181Bb.
/// Docs: https://docs.pyth.network/entropy
interface IEntropy {
    function requestV2(address provider, bytes32 userRandomNumber, uint32 gasLimit) external payable returns (uint64 seq);
    function getFeeV2(address provider, uint32 gasLimit) external view returns (uint128 fee);
    function getDefaultProvider() external view returns (address);
}

/// @notice Entropy calls `_entropyCallback` on the requester with the final random number.
abstract contract EntropyConsumer {
    function _entropyCallback(uint64 sequence, address provider, bytes32 randomNumber) external {
        require(msg.sender == _entropy(), "only Entropy");
        _onRandom(sequence, provider, randomNumber);
    }

    function _entropy() internal view virtual returns (address);
    function _onRandom(uint64 sequence, address provider, bytes32 randomNumber) internal virtual;
}
