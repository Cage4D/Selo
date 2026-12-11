import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { MeshWallet } from "@meshsdk/core";

const ENV_LOCAL = ".env.local";

async function main() {
  let content = existsSync(ENV_LOCAL) ? readFileSync(ENV_LOCAL, "utf-8") : "";
  const existing = /^MNEMONIC=(.*)$/m.exec(content)?.[1]?.trim() ?? "";

  let words: string[];
  if (existing.split(/\s+/).filter(Boolean).length >= 12) {
    words = existing.split(/\s+/).filter(Boolean);
    console.log("Existing MNEMONIC found in off-chain/.env.local (not overwritten).");
  } else {
    const brewed = MeshWallet.brew();
    words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const mnemonicLine = `MNEMONIC=${words.join(" ")}`;
    if (/^MNEMONIC=/m.test(content)) {
      content = content.replace(/^MNEMONIC=.*$/m, mnemonicLine);
    } else {
      content = `${content.trimEnd()}\n${mnemonicLine}\n`;
    }
    writeFileSync(ENV_LOCAL, content);
    console.log("Generated throwaway 24-word Preprod wallet into off-chain/.env.local.");
  }

  const wallet = new MeshWallet({
    networkId: 0,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();

  console.log("");
  console.log("Preprod deployer address (safe to share / fund from faucet):");
  console.log(`  ${address}`);
  console.log("");
  console.log("Fund with test ADA at: https://docs.cardano.org/cardano-testnets/tools/faucet");
  console.log("Select Environment: Preprod Testnet, Action: Receive test ADA.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
