import { TxFlow } from "../components/TxFlow";
import { TPROJ, TUSDM, fmt, unitOf } from "../lib/selo";
import { useWallet } from "../lib/wallet";

const AMOUNT = 1_000_000_000n; // 1,000 tokens at 6 decimals

export function Faucet() {
  const { client, balance } = useWallet();
  return (
    <section>
      <h2>Faucet</h2>
      <p>
        Selo on Preprod uses two test tokens anyone can mint: <b>tUSDM</b> (a stand-in stablecoin, used for strikes and
        premiums) and <b>tPROJ</b> (a stand-in project token). They have no value.
      </p>
      <p>
        You also need test ADA for fees and collateral: get it from the{" "}
        <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noreferrer">Cardano testnet faucet</a>{" "}
        (choose <b>Preprod</b>), then set about 5 ADA as collateral in your wallet's settings.
      </p>
      <table className="stack">
        <thead><tr><th>Token</th><th>You hold</th><th></th></tr></thead>
        <tbody>
          {[{ token: "tUSDM" as const, asset: TUSDM }, { token: "tPROJ" as const, asset: TPROJ }].map(({ token, asset }) => (
            <tr key={token}>
              <td data-label="Token">{token}</td>
              <td data-label="You hold">{fmt(balance.get(unitOf(asset)) ?? 0n, asset)}</td>
              <td>
                <TxFlow label={`Mint ${fmt(AMOUNT, asset)}`} build={() => client!.buildFaucet({ token, amount: AMOUNT })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
