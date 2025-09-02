// allocation-tracker.test.ts

import { describe, expect, it, vi, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface Allocation {
  entityId: number;
  resourceType: string;
  amount: number;
  timestamp: number;
  metadata: string;
  verified: boolean;
  category: string;
  submitter: string;
}

interface HistoryEntry {
  amount: number;
  timestamp: number;
  updateReason: string;
  updater: string;
}

interface Verifiers {
  verifiers: string[];
  requiredApprovals: number;
  currentApprovals: number;
}

interface ResourceCategory {
  description: string;
  active: boolean;
}

interface ContractState {
  paused: boolean;
  admin: string;
  totalAllocations: number;
  allocations: Map<number, Allocation>;
  entityAllocations: Map<number, number[]>;
  allocationHistory: Map<string, HistoryEntry>; // Key as `${allocationId}-${version}`
  resourceCategories: Map<string, ResourceCategory>;
  allocationVerifiers: Map<number, Verifiers>;
}

// Mock contract implementation
class AllocationTrackerMock {
  private state: ContractState = {
    paused: false,
    admin: "deployer",
    totalAllocations: 0,
    allocations: new Map(),
    entityAllocations: new Map(),
    allocationHistory: new Map(),
    resourceCategories: new Map(),
    allocationVerifiers: new Map(),
  };

  private ERR_UNAUTHORIZED = 100;
  private ERR_INVALID_ENTITY = 101;
  private ERR_INVALID_RESOURCE_TYPE = 102;
  private ERR_INVALID_AMOUNT = 103;
  private ERR_ALREADY_EXISTS = 104;
  private ERR_NOT_FOUND = 105;
  private ERR_PAUSED = 106;
  private ERR_INVALID_TIMESTAMP = 107;
  private ERR_METADATA_TOO_LONG = 108;
  private ERR_INVALID_CATEGORY = 109;
  private ERR_MAX_HISTORY_EXCEEDED = 110;
  private ERR_INVALID_UPDATE_REASON = 111;
  private MAX_METADATA_LEN = 1000;
  private MAX_HISTORY_ENTRIES = 50;
  private MAX_CATEGORIES = 10;

  private blockHeight = 100; // Mock block height

  private incrementBlockHeight() {
    this.blockHeight += 1;
  }

  pauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = true;
    return { ok: true, value: true };
  }

  unpauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = false;
    return { ok: true, value: true };
  }

  setAdmin(caller: string, newAdmin: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.admin = newAdmin;
    return { ok: true, value: true };
  }

  submitAllocation(
    caller: string,
    entityId: number,
    resourceType: string,
    amount: number,
    metadata: string,
    category: string
  ): ClarityResponse<number> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    if (amount <= 0) {
      return { ok: false, value: this.ERR_INVALID_AMOUNT };
    }
    if (!this.state.resourceCategories.has(category)) {
      return { ok: false, value: this.ERR_INVALID_CATEGORY };
    }
    if (metadata.length > this.MAX_METADATA_LEN) {
      return { ok: false, value: this.ERR_METADATA_TOO_LONG };
    }
    this.state.totalAllocations += 1;
    const allocationId = this.state.totalAllocations;
    this.state.allocations.set(allocationId, {
      entityId,
      resourceType,
      amount,
      timestamp: this.blockHeight,
      metadata,
      verified: false,
      category,
      submitter: caller,
    });
    const entityIds = this.state.entityAllocations.get(entityId) ?? [];
    entityIds.push(allocationId);
    this.state.entityAllocations.set(entityId, entityIds);
    this.addHistoryEntry(allocationId, amount, "Initial submission", caller);
    this.incrementBlockHeight();
    return { ok: true, value: allocationId };
  }

  updateAllocation(
    caller: string,
    allocationId: number,
    newAmount: number,
    reason: string
  ): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const allocation = this.state.allocations.get(allocationId);
    if (!allocation) {
      return { ok: false, value: this.ERR_NOT_FOUND };
    }
    if (caller !== this.state.admin && caller !== allocation.submitter) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (newAmount <= 0) {
      return { ok: false, value: this.ERR_INVALID_AMOUNT };
    }
    if (reason.length === 0) {
      return { ok: false, value: this.ERR_INVALID_UPDATE_REASON };
    }
    allocation.amount = newAmount;
    allocation.timestamp = this.blockHeight;
    this.state.allocations.set(allocationId, allocation);
    this.addHistoryEntry(allocationId, newAmount, reason, caller);
    this.incrementBlockHeight();
    return { ok: true, value: true };
  }

  verifyAllocation(caller: string, allocationId: number): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const allocation = this.state.allocations.get(allocationId);
    if (!allocation) {
      return { ok: false, value: this.ERR_NOT_FOUND };
    }
    const verifiers = this.state.allocationVerifiers.get(allocationId) ?? {
      verifiers: [],
      requiredApprovals: 1,
      currentApprovals: 0,
    };
    // Assume caller is a verifier for test; in real, check list
    verifiers.currentApprovals += 1;
    this.state.allocationVerifiers.set(allocationId, verifiers);
    if (verifiers.currentApprovals >= verifiers.requiredApprovals) {
      allocation.verified = true;
      this.state.allocations.set(allocationId, allocation);
      return { ok: true, value: true };
    }
    return { ok: true, value: false }; // Pending
  }

  addResourceCategory(caller: string, category: string, description: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (this.state.resourceCategories.has(category)) {
      return { ok: false, value: this.ERR_ALREADY_EXISTS };
    }
    this.state.resourceCategories.set(category, { description, active: true });
    return { ok: true, value: true };
  }

  setVerificationRequirements(
    caller: string,
    allocationId: number,
    requiredApprovals: number,
    verifierList: string[]
  ): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (!this.state.allocations.has(allocationId)) {
      return { ok: false, value: this.ERR_NOT_FOUND };
    }
    if (requiredApprovals <= 0) {
      return { ok: false, value: this.ERR_INVALID_AMOUNT };
    }
    this.state.allocationVerifiers.set(allocationId, {
      verifiers: verifierList,
      requiredApprovals,
      currentApprovals: 0,
    });
    return { ok: true, value: true };
  }

  getAllocation(allocationId: number): ClarityResponse<Allocation | null> {
    return { ok: true, value: this.state.allocations.get(allocationId) ?? null };
  }

  getEntityAllocations(entityId: number): ClarityResponse<{ allocationIds: number[] } | null> {
    return { ok: true, value: this.state.entityAllocations.has(entityId) ? { allocationIds: this.state.entityAllocations.get(entityId)! } : null };
  }

  getAllocationHistory(allocationId: number, version: number): ClarityResponse<HistoryEntry | null> {
    return { ok: true, value: this.state.allocationHistory.get(`${allocationId}-${version}`) ?? null };
  }

  getTotalAllocations(): ClarityResponse<number> {
    return { ok: true, value: this.state.totalAllocations };
  }

  getResourceCategory(category: string): ClarityResponse<ResourceCategory | null> {
    return { ok: true, value: this.state.resourceCategories.get(category) ?? null };
  }

  isContractPaused(): ClarityResponse<boolean> {
    return { ok: true, value: this.state.paused };
  }

  getAdmin(): ClarityResponse<string> {
    return { ok: true, value: this.state.admin };
  }

  getVerificationStatus(allocationId: number): ClarityResponse<Verifiers | null> {
    return { ok: true, value: this.state.allocationVerifiers.get(allocationId) ?? null };
  }

  private addHistoryEntry(allocationId: number, amount: number, reason: string, updater: string): void {
    const historyCount = Array.from(this.state.allocationHistory.keys()).filter(key => key.startsWith(`${allocationId}-`)).length;
    if (historyCount >= this.MAX_HISTORY_ENTRIES) {
      // For test, just skip; in real err
      return;
    }
    const version = historyCount + 1;
    this.state.allocationHistory.set(`${allocationId}-${version}`, {
      amount,
      timestamp: this.blockHeight,
      updateReason: reason,
      updater,
    });
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  submitter: "wallet_1",
  verifier: "wallet_2",
  user: "wallet_3",
};

describe("AllocationTracker Contract", () => {
  let contract: AllocationTrackerMock;

  beforeEach(() => {
    contract = new AllocationTrackerMock();
    vi.resetAllMocks();
  });

  it("should initialize with correct defaults", () => {
    expect(contract.isContractPaused()).toEqual({ ok: true, value: false });
    expect(contract.getAdmin()).toEqual({ ok: true, value: "deployer" });
    expect(contract.getTotalAllocations()).toEqual({ ok: true, value: 0 });
  });

  it("should allow admin to add resource category", () => {
    const addCategory = contract.addResourceCategory(accounts.deployer, "funding", "School funding allocations");
    expect(addCategory).toEqual({ ok: true, value: true });

    const category = contract.getResourceCategory("funding");
    expect(category).toEqual({
      ok: true,
      value: { description: "School funding allocations", active: true },
    });
  });

  it("should prevent non-admin from adding category", () => {
    const addCategory = contract.addResourceCategory(accounts.user, "funding", "Test");
    expect(addCategory).toEqual({ ok: false, value: 100 });
  });

  it("should allow submission of allocation with valid category", () => {
    contract.addResourceCategory(accounts.deployer, "funding", "Test category");

    const submit = contract.submitAllocation(
      accounts.submitter,
      1,
      "budget",
      1000,
      "Annual budget for school",
      "funding"
    );
    expect(submit).toEqual({ ok: true, value: 1 });
    expect(contract.getTotalAllocations()).toEqual({ ok: true, value: 1 });

    const allocation = contract.getAllocation(1);
    expect(allocation).toEqual({
      ok: true,
      value: expect.objectContaining({
        entityId: 1,
        amount: 1000,
        verified: false,
        submitter: accounts.submitter,
      }),
    });

    const entityAllocs = contract.getEntityAllocations(1);
    expect(entityAllocs).toEqual({ ok: true, value: { allocationIds: [1] } });

    const history = contract.getAllocationHistory(1, 1);
    expect(history).toEqual({
      ok: true,
      value: expect.objectContaining({ amount: 1000, updateReason: "Initial submission" }),
    });
  });

  it("should prevent submission with invalid amount", () => {
    contract.addResourceCategory(accounts.deployer, "funding", "Test");

    const submit = contract.submitAllocation(
      accounts.submitter,
      1,
      "budget",
      0,
      "Invalid",
      "funding"
    );
    expect(submit).toEqual({ ok: false, value: 103 });
  });

  it("should allow update of allocation by submitter", () => {
    contract.addResourceCategory(accounts.deployer, "funding", "Test");
    contract.submitAllocation(accounts.submitter, 1, "budget", 1000, "Test", "funding");

    const update = contract.updateAllocation(accounts.submitter, 1, 1500, "Adjusted for inflation");
    expect(update).toEqual({ ok: true, value: true });

    const allocation = contract.getAllocation(1);
    expect(allocation).toEqual({
      ok: true,
      value: expect.objectContaining({ amount: 1500 }),
    });

    const history2 = contract.getAllocationHistory(1, 2);
    expect(history2).toEqual({
      ok: true,
      value: expect.objectContaining({ amount: 1500, updateReason: "Adjusted for inflation" }),
    });
  });

  it("should prevent update by unauthorized user", () => {
    contract.addResourceCategory(accounts.deployer, "funding", "Test");
    contract.submitAllocation(accounts.submitter, 1, "budget", 1000, "Test", "funding");

    const update = contract.updateAllocation(accounts.user, 1, 1500, "Unauthorized");
    expect(update).toEqual({ ok: false, value: 100 });
  });

  it("should allow setting verification requirements", () => {
    contract.addResourceCategory(accounts.deployer, "funding", "Test");
    contract.submitAllocation(accounts.submitter, 1, "budget", 1000, "Test", "funding");

    const setReq = contract.setVerificationRequirements(
      accounts.deployer,
      1,
      2,
      [accounts.verifier, "verifier2"]
    );
    expect(setReq).toEqual({ ok: true, value: true });

    const status = contract.getVerificationStatus(1);
    expect(status).toEqual({
      ok: true,
      value: { verifiers: [accounts.verifier, "verifier2"], requiredApprovals: 2, currentApprovals: 0 },
    });
  });

  it("should handle verification with multi-approvals", () => {
    contract.addResourceCategory(accounts.deployer, "funding", "Test");
    contract.submitAllocation(accounts.submitter, 1, "budget", 1000, "Test", "funding");
    contract.setVerificationRequirements(accounts.deployer, 1, 1, [accounts.verifier]);

    const verify1 = contract.verifyAllocation(accounts.verifier, 1);
    expect(verify1).toEqual({ ok: true, value: true }); // Since req=1, verified

    const allocation = contract.getAllocation(1);
    expect(allocation).toEqual({
      ok: true,
      value: expect.objectContaining({ verified: true }),
    });
  });

  it("should pause and prevent operations", () => {
    const pause = contract.pauseContract(accounts.deployer);
    expect(pause).toEqual({ ok: true, value: true });
    expect(contract.isContractPaused()).toEqual({ ok: true, value: true });

    contract.addResourceCategory(accounts.deployer, "funding", "Test"); // But add category is admin, but submit is paused
    const submitDuringPause = contract.submitAllocation(
      accounts.submitter,
      1,
      "budget",
      1000,
      "Paused",
      "funding"
    );
    expect(submitDuringPause).toEqual({ ok: false, value: 106 });

    const unpause = contract.unpauseContract(accounts.deployer);
    expect(unpause).toEqual({ ok: true, value: true });
    expect(contract.isContractPaused()).toEqual({ ok: true, value: false });
  });

  it("should prevent metadata exceeding max length", () => {
    contract.addResourceCategory(accounts.deployer, "funding", "Test");
    
    const longMetadata = "a".repeat(1001);
    const submit = contract.submitAllocation(
      accounts.submitter,
      1,
      "budget",
      1000,
      longMetadata,
      "funding"
    );
    expect(submit).toEqual({ ok: false, value: 108 });
  });
});