#!/usr/bin/env bash
# Installs the pinned Solidity dependencies into contracts/lib (gitignored).
# Run once after cloning, before `forge build` / `forge test`. CI runs it too.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf lib/openzeppelin-contracts lib/forge-std
forge install --no-git OpenZeppelin/openzeppelin-contracts@v5.7.0 foundry-rs/forge-std@v1.17.0
