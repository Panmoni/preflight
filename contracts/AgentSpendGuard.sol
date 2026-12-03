// SPDX-License-Identifier: MIT
pragma solidity 0.8.35;

/// @title AgentSpendGuard
/// @notice The only way Preflight's agent can move money out of its Bloxchain treasury
/// (R27, PAN-572). The treasury is a Bloxchain BasicAccount. The agent's role on that
/// account may call exactly one function, `pay` on this contract, so every agent payment
/// passes through here, and this contract refuses:
///   - a payee that is not on the vendor allowlist;
///   - a payment that would take this UTC day's total over the daily cap.
/// Only the account itself can change the allowlist or the cap. The account runs those
/// changes, and every withdrawal, through its owner's timelock, so the agent key can
/// neither raise its own limits nor drain the treasury. (The owner's key can still
/// reconfigure the account directly; the guard limits the agent, not the owner.)
/// @dev Native coin only (HBAR on Hedera, ETH elsewhere). Holds no funds between calls:
/// `pay` forwards its whole msg.value to the vendor or reverts.
contract AgentSpendGuard {
    /// @notice The Bloxchain BasicAccount that owns this guard and holds the treasury.
    address public immutable account;
    /// @notice Most the agent may pay out per UTC day, in wei (weibar on Hedera's EVM: 1e18 per HBAR).
    uint256 public dailyCap;
    mapping(address => bool) public isVendor;
    /// @notice Total paid out per UTC day, keyed by block.timestamp / 1 days.
    mapping(uint256 => uint256) public spentOnDay;

    event VendorSet(address indexed vendor, bool allowed);
    event DailyCapSet(uint256 cap);
    event Paid(address indexed vendor, uint256 amount, uint256 indexed day, uint256 spentToday);

    error NotAccount(address caller);
    error ZeroAddress();
    error ZeroAmount();
    error InvalidVendor(address vendor);
    error VendorNotListed(address vendor);
    error DailyCapExceeded(uint256 day, uint256 amount, uint256 remaining);
    error PaymentFailed(address vendor);

    modifier onlyAccount() {
        if (msg.sender != account) revert NotAccount(msg.sender);
        _;
    }

    constructor(address account_, uint256 dailyCap_, address[] memory vendors) {
        if (account_ == address(0)) revert ZeroAddress();
        account = account_;
        dailyCap = dailyCap_;
        emit DailyCapSet(dailyCap_);
        for (uint256 i = 0; i < vendors.length; i++) _setVendor(vendors[i], true);
    }

    /// @notice Forward msg.value to a listed vendor, inside today's cap.
    function pay(address vendor) external payable onlyAccount {
        if (msg.value == 0) revert ZeroAmount();
        if (!isVendor[vendor]) revert VendorNotListed(vendor);
        uint256 day = block.timestamp / 1 days;
        uint256 spent = spentOnDay[day];
        if (spent + msg.value > dailyCap) {
            revert DailyCapExceeded(day, msg.value, dailyCap > spent ? dailyCap - spent : 0);
        }
        spentOnDay[day] = spent + msg.value;
        (bool ok,) = vendor.call{value: msg.value}("");
        if (!ok) revert PaymentFailed(vendor);
        emit Paid(vendor, msg.value, day, spent + msg.value);
    }

    function setVendor(address vendor, bool allowed) external onlyAccount {
        _setVendor(vendor, allowed);
    }

    function setDailyCap(uint256 cap) external onlyAccount {
        dailyCap = cap;
        emit DailyCapSet(cap);
    }

    /// @notice What the agent may still pay out today.
    function remainingToday() external view returns (uint256) {
        uint256 spent = spentOnDay[block.timestamp / 1 days];
        return dailyCap > spent ? dailyCap - spent : 0;
    }

    function _setVendor(address vendor, bool allowed) private {
        if (vendor == address(0)) revert ZeroAddress();
        // Paying the guard or the account itself would trap or loop funds.
        if (allowed && (vendor == address(this) || vendor == account)) revert InvalidVendor(vendor);
        isVendor[vendor] = allowed;
        emit VendorSet(vendor, allowed);
    }
}
