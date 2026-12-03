import { describe, expect, it } from "vitest";
import { loadConfig, usdToMicro } from "../src/config.js";

const base = { PREFLIGHT_ACCOUNT_ID: "0.0.7001" };

describe("ledger and spend-cap config", () => {
  it("defaults to a $0.50 hourly cap, no builder accounts and no hosting", () => {
    const c = loadConfig(base);
    expect(c.spendCapUsdMicroPerHour).toBe(500_000);
    expect(c.builderAccountIds).toEqual([]);
    expect(c.hosting).toBeNull();
  });

  it("caps one data purchase at $0.01 by default and refuses a zero cap", () => {
    expect(loadConfig(base).maxPurchaseUsdMicro).toBe(10_000);
    expect(loadConfig({ ...base, MAX_PURCHASE_USD: "0.005" }).maxPurchaseUsdMicro).toBe(5_000);
    expect(() => loadConfig({ ...base, MAX_PURCHASE_USD: "0" })).toThrow(/MAX_PURCHASE_USD/);
    expect(() => loadConfig({ ...base, MAX_PURCHASE_USD: "1e-3" })).toThrow(/MAX_PURCHASE_USD/);
  });

  it("reads LLM token prices and refuses a malformed one", () => {
    expect(loadConfig(base).deepinfraPrice).toEqual({ inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 });
    expect(loadConfig({ ...base, ANTHROPIC_PRICE_USD_PER_MTOK: "1, 5" }).anthropicPrice).toEqual({ inputPerMillionUsd: 1, outputPerMillionUsd: 5 });
    expect(() => loadConfig({ ...base, DEEPINFRA_PRICE_USD_PER_MTOK: "0.20" })).toThrow(/DEEPINFRA_PRICE_USD_PER_MTOK/);
    expect(() => loadConfig({ ...base, DEEPINFRA_PRICE_USD_PER_MTOK: "-1,2" })).toThrow(/DEEPINFRA_PRICE_USD_PER_MTOK/);
  });

  it("refuses a zero or absurd token price, which would mis-size every reserve", () => {
    for (const bad of ["0,0.60", "0.20,0", "1001,1", "0.20,99999"]) {
      expect(() => loadConfig({ ...base, ANTHROPIC_PRICE_USD_PER_MTOK: bad })).toThrow(/ANTHROPIC_PRICE_USD_PER_MTOK/);
    }
    expect(loadConfig({ ...base, ANTHROPIC_PRICE_USD_PER_MTOK: "1000,1000" }).anthropicPrice).toEqual({ inputPerMillionUsd: 1000, outputPerMillionUsd: 1000 });
  });

  it("needs a price for a changed model, so the default price never bills another model", () => {
    expect(() => loadConfig({ ...base, DEEPINFRA_MODEL: "other/model" })).toThrow(/DEEPINFRA_PRICE_USD_PER_MTOK/);
    expect(() => loadConfig({ ...base, ANTHROPIC_MODEL: "claude-opus-5-5" })).toThrow(/ANTHROPIC_PRICE_USD_PER_MTOK/);
    // Naming the default model keeps the default price.
    expect(loadConfig({ ...base, DEEPINFRA_MODEL: "deepseek-ai/DeepSeek-V4.1-Flash" }).deepinfraPrice).toEqual({ inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 });
    const c = loadConfig({ ...base, ANTHROPIC_MODEL: "claude-opus-5-5", ANTHROPIC_PRICE_USD_PER_MTOK: "5,25" });
    expect(c).toMatchObject({ anthropicModel: "claude-opus-5-5", anthropicPrice: { inputPerMillionUsd: 5, outputPerMillionUsd: 25 } });
  });

  it("parses builder accounts and refuses a malformed one", () => {
    expect(loadConfig({ ...base, BUILDER_ACCOUNT_IDS: "0.0.1, 0.0.2" }).builderAccountIds).toEqual(["0.0.1", "0.0.2"]);
    expect(() => loadConfig({ ...base, BUILDER_ACCOUNT_IDS: "0.0.1,alice" })).toThrow(/BUILDER_ACCOUNT_IDS/);
  });

  it("needs a provider and invoice line once hosting has a monthly cost", () => {
    expect(() => loadConfig({ ...base, HOSTING_USD_PER_MONTH: "6" })).toThrow(/HOSTING_PROVIDER/);
    const c = loadConfig({
      ...base,
      HOSTING_USD_PER_MONTH: "6.08",
      HOSTING_PROVIDER: "Hetzner",
      HOSTING_INVOICE_LINE: "CX22, Dec 2026",
    });
    expect(c.hosting).toEqual({
      provider: "Hetzner",
      usdMicroPerMonth: 6_080_000,
      invoiceLine: "CX22, Dec 2026",
      startDate: "2026-12-03",
    });
  });

  it("refuses a half-set hosting block rather than drop hosting silently", () => {
    expect(() => loadConfig({ ...base, HOSTING_PROVIDER: "Hetzner" })).toThrow(/HOSTING_USD_PER_MONTH must be set/);
  });

  it("refuses an impossible start date", () => {
    const env = { ...base, HOSTING_USD_PER_MONTH: "6", HOSTING_PROVIDER: "p", HOSTING_INVOICE_LINE: "l", HOSTING_START_DATE: "2026-02-31" };
    expect(() => loadConfig(env)).toThrow(/HOSTING_START_DATE/);
  });

  it("treats an empty hosting start date as the default", () => {
    const env = { ...base, HOSTING_USD_PER_MONTH: "6", HOSTING_PROVIDER: "p", HOSTING_INVOICE_LINE: "l", HOSTING_START_DATE: "" };
    expect(loadConfig(env).hosting?.startDate).toBe("2026-12-03");
  });

  it("refuses a malformed hosting start date", () => {
    expect(() =>
      loadConfig({
        ...base,
        HOSTING_USD_PER_MONTH: "6",
        HOSTING_PROVIDER: "p",
        HOSTING_INVOICE_LINE: "l",
        HOSTING_START_DATE: "Dec 3",
      }),
    ).toThrow(/HOSTING_START_DATE/);
  });
});

describe("HCS config", () => {
  const hcsEnv = { ...base, HCS_TOPIC_ID: "0.0.9001", HCS_OPERATOR_ID: "0.0.7002", HCS_OPERATOR_KEY: "302e" };

  it("is off when no topic is set", () => {
    expect(loadConfig(base).hcs).toBeNull();
  });

  it("reads the topic and operator, and keeps the key out of the config", () => {
    const c = loadConfig(hcsEnv);
    expect(c.hcs).toEqual({ topicId: "0.0.9001", operatorId: "0.0.7002" });
    expect(JSON.stringify(c)).not.toContain("302e");
  });

  it("refuses a half-set or malformed HCS block", () => {
    expect(() => loadConfig({ ...base, HCS_OPERATOR_ID: "0.0.7002" })).toThrow(/HCS_TOPIC_ID must be set/);
    expect(() => loadConfig({ ...hcsEnv, HCS_TOPIC_ID: "topic" })).toThrow(/HCS_TOPIC_ID must be a topic ID/);
    expect(() => loadConfig({ ...hcsEnv, HCS_OPERATOR_ID: "" })).toThrow(/HCS_OPERATOR_ID/);
    expect(() => loadConfig({ ...hcsEnv, HCS_OPERATOR_KEY: " " })).toThrow(/HCS_OPERATOR_KEY/);
    expect(() => loadConfig({ ...base, HCS_SUBMIT_KEY: "302e" })).toThrow(/HCS_TOPIC_ID must be set/);
    expect(() => loadConfig({ ...hcsEnv, HCS_OPERATOR_ID: base.PREFLIGHT_ACCOUNT_ID })).toThrow(/its own account/);
    expect(() => loadConfig({ ...hcsEnv, HCS_OPERATOR_ID: base.PREFLIGHT_ACCOUNT_ID.replace("0.0.", "0.0.0") })).toThrow(/its own account/);
    // A demo never pays HCS fees from the real agent's account either; refused offline, so a mirror outage cannot skip it (PAN-586).
    const demoHcs = { ...hcsEnv, PREFLIGHT_INSTANCE: "demo", MAIN_AGENT_ACCOUNT_ID: "0.0.9" };
    expect(() => loadConfig({ ...demoHcs, HCS_OPERATOR_ID: "0.0.009" })).toThrow(/HCS_OPERATOR_ID must not be MAIN_AGENT_ACCOUNT_ID/);
    expect(loadConfig(demoHcs).hcs?.operatorId).toBe("0.0.7002");
  });
});

describe("treasury guard config", () => {
  const guard = {
    GUARD_RPC_URL: "https://ethereum-sepolia-rpc.publicnode.com",
    GUARD_CHAIN_ID: "11155111",
    GUARD_ACCOUNT_ADDRESS: "0x00000000000000000000000000000000000000aa",
    GUARD_CONTRACT_ADDRESS: "0x00000000000000000000000000000000000000bb",
  };

  it("is off when no GUARD_* variable is set", () => {
    expect(loadConfig(base).treasuryGuard).toBeNull();
  });

  it("parses a full guard block", () => {
    expect(loadConfig({ ...base, ...guard }).treasuryGuard).toEqual({
      rpcUrl: guard.GUARD_RPC_URL,
      chainId: 11155111,
      account: guard.GUARD_ACCOUNT_ADDRESS,
      guard: guard.GUARD_CONTRACT_ADDRESS,
    });
  });

  it("refuses a half-set guard block and names what is missing", () => {
    expect(() => loadConfig({ ...base, GUARD_RPC_URL: guard.GUARD_RPC_URL })).toThrow(
      /GUARD_CHAIN_ID, GUARD_ACCOUNT_ADDRESS, GUARD_CONTRACT_ADDRESS must be set/,
    );
  });

  it("refuses to start with the treasury owner's key in its env", () => {
    expect(() => loadConfig({ ...base, GUARD_OWNER_PRIVATE_KEY: "0xabc" })).toThrow(/GUARD_OWNER_PRIVATE_KEY must not be/);
  });

  it("refuses a malformed address, chain id or URL", () => {
    expect(() => loadConfig({ ...base, ...guard, GUARD_CONTRACT_ADDRESS: "0.0.123" })).toThrow(/GUARD_CONTRACT_ADDRESS/);
    expect(() => loadConfig({ ...base, ...guard, GUARD_CHAIN_ID: "sepolia" })).toThrow(/GUARD_CHAIN_ID/);
    expect(() => loadConfig({ ...base, ...guard, GUARD_RPC_URL: "ws://x" })).toThrow(/GUARD_RPC_URL/);
    expect(() => loadConfig({ ...base, ...guard, GUARD_RPC_URL: "http://rpc.example" })).toThrow(/GUARD_RPC_URL/);
  });
});

describe("usdToMicro", () => {
  it("converts exactly", () => {
    expect(usdToMicro("K", "0.5")).toBe(500_000);
    expect(usdToMicro("K", "1.000001")).toBe(1_000_001);
    expect(usdToMicro("K", "12")).toBe(12_000_000);
  });

  it("refuses more than six decimals, signs and junk", () => {
    for (const bad of ["0.0000001", "-1", "1e3", "", "abc"]) expect(() => usdToMicro("K", bad)).toThrow(/K must/);
  });
});

describe("loadConfig", () => {
  it("defaults to the plan's prices, the network's mirror node and a 4 s LLM timeout", () => {
    expect(loadConfig(base)).toMatchObject({
      priceQuickUsd: "0.005",
      priceStandardUsd: "0.02",
      priceDeepUsd: "0.10",
      mirrorNodeUrl: "https://testnet.mirrornode.hedera.com",
      llmTimeoutMs: 4000,
      deepinfraApiKey: undefined,
      anthropicApiKey: undefined,
      labelSetVersion: "v2",
    });
  });

  it("accepts Blocky402 on mainnet and refuses a testnet, plain-http or credentialed facilitator", () => {
    const mainnet = { ...base, HEDERA_NETWORK: "hedera:mainnet" };
    expect(loadConfig({ ...mainnet, FACILITATOR_URLS: "https://api.blocky402.com" }).facilitatorUrls).toEqual(["https://api.blocky402.com"]);
    expect(() => loadConfig({ ...mainnet, FACILITATOR_URLS: "https://x402.org/facilitator" })).toThrow(/testnet facilitator \(x402.org\)/);
    expect(() => loadConfig({ ...mainnet, FACILITATOR_URLS: "https://api.testnet.blocky402.com" })).toThrow(/testnet facilitator/);
    expect(() => loadConfig({ ...base, FACILITATOR_URLS: "http://facilitator.example" })).toThrow(/https/);
    expect(() => loadConfig({ ...base, FACILITATOR_URLS: "https://u:p@facilitator.example" })).toThrow(/credentials/);
    expect(loadConfig(base).facilitatorUrls).toEqual(["https://x402.org/facilitator"]);
  });

  it("takes LABEL_SET_VERSION as none or vN, and nothing that could leave labels/sets", () => {
    expect(loadConfig({ ...base, LABEL_SET_VERSION: "none" }).labelSetVersion).toBe("none");
    expect(loadConfig({ ...base, LABEL_SET_VERSION: "v2" }).labelSetVersion).toBe("v2");
    expect(() => loadConfig({ ...base, LABEL_SET_VERSION: "../v1" })).toThrow(/LABEL_SET_VERSION/);
  });

  it("refuses a Standard price below Quick", () => {
    expect(() => loadConfig({ ...base, PRICE_QUICK_USD: "0.02", PRICE_STANDARD_USD: "0.01" })).toThrow("must not be below");
  });

  it("refuses a Deep price below Standard", () => {
    expect(() => loadConfig({ ...base, PRICE_DEEP_USD: "0.01" })).toThrow("PRICE_DEEP_USD must not be below PRICE_STANDARD_USD");
  });

  it("refuses a mirror URL that is not https or carries credentials", () => {
    expect(() => loadConfig({ ...base, MIRROR_NODE_URL: "http://mirror.example" })).toThrow("https URL without credentials");
    expect(() => loadConfig({ ...base, MIRROR_NODE_URL: "https://u:p@mirror.example" })).toThrow("https URL without credentials");
    expect(() => loadConfig({ ...base, MIRROR_NODE_URL: "not a url" })).toThrow("must be a URL");
  });

  it("refuses an LLM timeout under 500 ms", () => {
    expect(() => loadConfig({ ...base, LLM_TIMEOUT_MS: "0" })).toThrow("at least 500");
  });
});

describe("policy config", () => {
  it("defaults to the main instance, $0.50 a day fixed, demand pricing +50% over 30 rpm, no topic", () => {
    const c = loadConfig(base);
    expect(c.policy).toEqual({ instance: "main", mainAgentAccountId: null, fixedCostUsdMicroPerDay: 500_000, demandRpmThreshold: 30, demandPriceUpPct: 50 });
    expect(c.hcs).toBeNull();
  });

  it("refuses a demo instance that would drain the real agent", () => {
    expect(() => loadConfig({ ...base, PREFLIGHT_INSTANCE: "demo" })).toThrow(/MAIN_AGENT_ACCOUNT_ID/);
    expect(() => loadConfig({ ...base, PREFLIGHT_INSTANCE: "demo", MAIN_AGENT_ACCOUNT_ID: "0.0.7001" })).toThrow(/its own account/);
    expect(() => loadConfig({ ...base, PREFLIGHT_INSTANCE: "demo", MAIN_AGENT_ACCOUNT_ID: "0.0.07001" })).toThrow(/its own account/);
    const demo = loadConfig({ ...base, PREFLIGHT_INSTANCE: "demo", MAIN_AGENT_ACCOUNT_ID: "0.0.9" }).policy;
    expect(demo.instance).toBe("demo");
    // Kept so the boot can check the demo's keys against the main agent's paying key too (PAN-586).
    expect(demo.mainAgentAccountId).toBe("0.0.9");
    // The main instance ignores it.
    expect(loadConfig({ ...base, MAIN_AGENT_ACCOUNT_ID: "0.0.9" }).policy.mainAgentAccountId).toBeNull();
  });

  it("refuses an unknown instance, a malformed topic and a threshold too low to fall back from", () => {
    expect(() => loadConfig({ ...base, PREFLIGHT_INSTANCE: "staging" })).toThrow(/PREFLIGHT_INSTANCE/);
    expect(() => loadConfig({ ...base, HCS_TOPIC_ID: "topic" })).toThrow(/HCS_TOPIC_ID/);
    expect(() => loadConfig({ ...base, DEMAND_RPM_THRESHOLD: "1" })).toThrow(/DEMAND_RPM_THRESHOLD/);
    expect(() => loadConfig({ ...base, DEMAND_RPM_THRESHOLD: "100001" })).toThrow(/DEMAND_RPM_THRESHOLD/);
    expect(() => loadConfig({ ...base, DEMAND_PRICE_UP_PCT: "501" })).toThrow(/DEMAND_PRICE_UP_PCT/);
  });

  it("shares DAILY_FIXED_COST_USD with the balance alert and refuses zero", () => {
    expect(loadConfig({ ...base, DAILY_FIXED_COST_USD: "1.25" }).policy.fixedCostUsdMicroPerDay).toBe(1_250_000);
    expect(() => loadConfig({ ...base, DAILY_FIXED_COST_USD: "0" })).toThrow(/above 0/);
  });
});

describe("public books config", () => {
  it("names no payer and has no peers by default", () => {
    const c = loadConfig(base);
    expect(c.booksPublicPayers).toEqual(new Map());
    expect(c.booksPeerUrls).toEqual([]);
  });

  it("reads the payers who agreed to be named", () => {
    const c = loadConfig({ ...base, BOOKS_PUBLIC_PAYERS: "0.0.8001=Team Alpha, 0.0.8002 = Beta Bot (v2)" });
    expect([...c.booksPublicPayers]).toEqual([
      ["0.0.8001", "Team Alpha"],
      ["0.0.8002", "Beta Bot (v2)"],
    ]);
  });

  it.each(["0.0.8001", "alice=Team", "0.0.8001=", "0.0.8001=<script>", `0.0.8001=${"x".repeat(41)}`, "0.0.8001=A,0.0.8001=B"])(
    "refuses BOOKS_PUBLIC_PAYERS %j",
    (raw) => {
      expect(() => loadConfig({ ...base, BOOKS_PUBLIC_PAYERS: raw })).toThrow(/BOOKS_PUBLIC_PAYERS/);
    },
  );

  it("reads peer origins and refuses anything but an https origin", () => {
    expect(loadConfig({ ...base, BOOKS_PEER_URLS: "https://mainnet.preflight.example/, http://localhost:8403" }).booksPeerUrls).toEqual([
      "https://mainnet.preflight.example",
      "http://localhost:8403",
    ]);
    // One env file on both instances: each drops its own origin, and duplicates go.
    const shared = { ...base, BOOKS_PEER_URLS: "https://testnet.example,https://mainnet.example,https://mainnet.example/" };
    expect(loadConfig({ ...shared, PUBLIC_BASE_URL: "https://testnet.example" }).booksPeerUrls).toEqual(["https://mainnet.example"]);
    expect(loadConfig({ ...shared, PUBLIC_BASE_URL: "https://mainnet.example" }).booksPeerUrls).toEqual(["https://testnet.example"]);
    for (const raw of ["http://mainnet.preflight.example", "https://a.example/books", "https://u:p@a.example", "not a url"]) {
      expect(() => loadConfig({ ...base, BOOKS_PEER_URLS: raw })).toThrow(/BOOKS_PEER_URLS/);
    }
  });
});
