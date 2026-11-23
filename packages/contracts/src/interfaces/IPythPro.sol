// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Pyth Pro (formerly Pyth Lazer) on-chain verifier. Base mainnet: 0xACeA761c27A909d4D3895128EBe6370FDE2dF481.
/// It checks the signature on a signed price update against Pyth's trusted signers and returns the signed payload.
/// It stores no price. Docs: https://docs.pyth.network/pro/contract-addresses
interface IPythPro {
    function verifyUpdate(bytes calldata update) external payable returns (bytes memory payload, address signer);
    function verification_fee() external view returns (uint256);
}
