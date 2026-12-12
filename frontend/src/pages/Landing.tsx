import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Arrow, Brand, appLinks } from "../components/Brand";
import { Icon } from "../components/Icon";
import Menu01Icon from "@hugeicons/core-free-icons/Menu01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import SecurityCheckIcon from "@hugeicons/core-free-icons/SecurityCheckIcon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import ArrowLeftRightIcon from "@hugeicons/core-free-icons/ArrowLeftRightIcon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import { Glass, useMotion } from "../components/Glass";
import "./landing.css";

// Load the SDK and start both reads on intent, keeping them off the critical
// path for people who only visit the landing page.
function prepareDashboard() {
  void import("../lib/data").then(({ preloadMarket }) => preloadMarket()).catch(() => {
    // A normal navigation will retry the import and show the query state.
  });
}

const source = "https://github.com/Cage4D/Selo";
const chapters = [
  ["#strategies", "Strategies"], ["#how-it-works", "How it works"],
  ["#example", "Settlement"], ["#testnet", "Get started"], ["#principles", "Protocol design"],
  ["#questions", "Questions"],
];

function SiteLinks({ label }: { label: string }) {
  return (
    <nav className="site-links" aria-label={label}>
      <div>{chapters.map(([href, text]) => <a key={href} href={href}>{text}</a>)}</div>
      <div>{appLinks.map(([to, text]) => <Link key={to} to={to}>{text}</Link>)}</div>
    </nav>
  );
}

function Header() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <header className="masthead">
      <Brand />
      <button className="menu-switch" aria-haspopup="dialog" aria-expanded={open} onClick={() => {
        dialog.current?.showModal();
        setOpen(true);
      }}>Menu <Icon icon={Menu01Icon} size={22} /></button>
      <dialog ref={dialog} aria-label="Navigation" onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === dialog.current || (event.target as Element).closest("a")) dialog.current?.close();
        }}>
        <div className="menu-panel">
          <button className="menu-switch" onClick={() => dialog.current?.close()}>Close <Icon icon={Cancel01Icon} size={22} /></button>
          <SiteLinks label="Main" />
          <a className="source" href={source} target="_blank" rel="noreferrer">View source on GitHub <Arrow /></a>
        </div>
      </dialog>
    </header>
  );
}

const strategies = [
  {
    title: "Covered calls", image: "call", action: "Write options", path: "/write",
    body: "Lock ADA in a vault and set a premium. If the buyer exercises, you sell your ADA at the agreed price. You keep the premium either way.",
  },
  {
    title: "Cash-secured puts", image: "put", action: "Explore puts", path: "/protect",
    body: "Buy the right to sell ADA at a fixed price before expiry. The writer locks enough tUSDM in the vault to cover the purchase.",
  },
];

const stages = [
  ["The writer locks collateral", "The writer chooses the price, expiry and premium, then deposits the assets needed to settle the contract into a Cardano vault."],
  ["The buyer gets a token", "When the buyer pays the premium, the vault issues an option token in the same transaction. The buyer can hold it or transfer it to another wallet."],
  ["The holder decides", "Before expiry, the holder can exchange the token and the agreed payment for the assets in the vault. If the option expires unused, the writer can reclaim the collateral."],
];

const questions: [string, React.ReactNode][] = [
  ["Can I try Selo without a wallet?", <>Yes. You can <Link to="/markets">browse every series</Link>, compare premiums and inspect individual vaults. To try a transaction, connect a Preprod wallet and use test tokens.</>],
  ["Where do I get test tokens?", <>Start with test ADA from the Cardano testnet faucet. Then use the <Link to="/faucet">Selo faucet</Link> for tUSDM. Both tokens are for testing on Preprod and have no monetary value.</>],
  ["What’s the difference between an offer and an option?", <>An offer is a writer’s invitation to buy at a stated premium. When the offer closes, new buyers can no longer take it. Anyone who already bought an option can still exercise it until the option expires.</>],
  ["How do I exercise an option?", <>Open <Link to="/portfolio">Portfolio</Link>, select the number of lots, then review the assets you’ll pay and receive. You must exercise before expiry. Selo doesn’t exercise options automatically.</>],
];

function Settlement() {
  const [amount, setAmount] = useState(100);
  return (
    <section id="example">
      <div className="section-label">Settlement</div>
      <div className="reveal">
        <h2>One call, two outcomes.</h2>
        <p>A writer locks {amount.toLocaleString()} ADA at a strike price of 0.20 tUSDM per ADA. The buyer pays {amount * .02} ADA upfront as a premium.</p>
        <div className="example-amount" role="group" aria-label="Example contract size">
          {[50, 100, 500].map(size => (
            <button key={size} aria-pressed={size === amount} onClick={() => setAmount(size)}>{size} ADA</button>
          ))}
        </div>
        <small>Illustrative amounts before fees.</small>
      </div>
      <div className="pair outcomes" aria-live="polite">
        <div className="reveal">
          <h3>The buyer exercises</h3>
          <p>The buyer pays {amount * .2} tUSDM and receives {amount} ADA. The writer receives the payment and keeps the {amount * .02} ADA premium.</p>
        </div>
        <div className="reveal">
          <h3>The option expires</h3>
          <p>The writer reclaims {amount} ADA and keeps the {amount * .02} ADA premium. The buyer’s right to buy at the agreed price ends.</p>
        </div>
      </div>
    </section>
  );
}

function Principles() {
  return (
    <section id="principles">
      <div className="section-label">Protocol design</div>
      <h2 className="reveal">What the vault<br />guarantees on-chain.</h2>
      <div className="principles">
        <div className="reveal">
          <Icon icon={SecurityCheckIcon} stroke={1.35} />
          <h3>Full backing</h3>
          <p>Writers can withdraw unused collateral. The assets needed for outstanding options stay locked until exercise or expiry.</p>
        </div>
        <div className="reveal">
          <Icon icon={Layers01Icon} stroke={1.35} />
          <h3>Independent vaults</h3>
          <p>Each writer funds a separate vault. Tokens with the same terms can settle against any matching vault with enough open lots.</p>
        </div>
        <div className="reveal">
          <Icon icon={ArrowLeftRightIcon} stroke={1.35} />
          <h3>Direct settlement</h3>
          <p>Holders choose when to exercise before expiry. The contract exchanges the assets at the strike price without consulting an external price feed.</p>
        </div>
      </div>
      <Link className="line-link" to="/protocol">View on-chain evidence <Arrow /></Link>
    </section>
  );
}

export function Landing() {
  const page = useRef<HTMLDivElement>(null);
  const motion = useMotion();
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("visible");
        observer.unobserve(entry.target);
      }
    });
    page.current?.querySelectorAll(".reveal").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);

  return (
    <div className="landing" ref={page} id="top">
      <a className="skip" href="#strategies">Skip to strategies</a>
      <div className="hero">
        <Header />
        <div className="intro">
          <h1>
            <span><span>Options on Cardano,</span></span>{" "}
            <span><span>fully collateralised.</span></span>
          </h1>
          <p>Selo lets you buy and write covered calls and cash-secured puts directly from your wallet on Cardano Preprod.</p>
          <Link className="line-link" to="/dashboard" onPointerEnter={prepareDashboard} onFocus={prepareDashboard}>Launch dashboard</Link>
        </div>
        <Glass motion={motion} />
      </div>

      <main>
        <section id="strategies">
          <div className="section-label">Strategies</div>
          <h2 className="reveal">One protocol.<br />Two ways to use ADA.</h2>
          <p className="reveal">Offer your ADA at a price you choose, or secure the right to sell it later. Each option has a fixed price and expiry.</p>
          <div className="pair">
            {strategies.map(({ title, image, action, path, body }) => (
              <Link to={path} key={title} className="strategy reveal">
                <img src={`/art/${image}.webp`} alt="" loading="lazy" width="1536" height="1024" />
                <div className="strategy-heading"><h3>{title}</h3><span>{action} <Arrow /></span></div>
                <p>{body}</p>
              </Link>
            ))}
          </div>
        </section>

        <section id="how-it-works">
          <div className="section-label">How it works</div>
          <div className="pair">
            <div className="reveal">
              <h2>From vault<br />to settlement.</h2>
              <p>When a buyer pays the premium, the option moves to their wallet. The collateral stays in the vault until the contract settles or expires.</p>
              <Link className="line-link" to="/protocol">Inspect the contracts <Arrow /></Link>
            </div>
            <div className="stages reveal">
              {stages.map(([step, body], index) => (
                <details name="stages" key={step} open={index === 0}>
                  <summary><span>0{index + 1}</span>{step}<Icon icon={PlusSignIcon} size={22} /></summary>
                  <p>{body}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
        <div className="story">
          <Glass spiral motion={motion} />
          <Settlement />
          <section id="testnet">
            <div className="section-label">Get started</div>
            <div className="reveal">
              <h2>Try your first option<br />on Cardano Preprod.</h2>
              <p>Browse the markets without a wallet. When you’re ready, connect a Preprod wallet, get test tokens and follow a contract through settlement.</p>
              <div className="test-actions">
                <Link className="line-link" to="/dashboard" onPointerEnter={prepareDashboard} onFocus={prepareDashboard}>Launch dashboard</Link>
                <Link className="line-link" to="/guide">Setup guide <Arrow /></Link>
              </div>
            </div>
          </section>
          <Principles />
          <section id="questions">
            <div className="section-label">Questions</div>
            <div className="pair">
              <h2 className="reveal">Before you start.</h2>
              <div className="stages reveal">
                {questions.map(([question, answer]) => (
                  <details name="questions" key={question}>
                    <summary>{question}<Icon icon={PlusSignIcon} size={22} /></summary>
                    <p>{answer}</p>
                  </details>
                ))}
              </div>
            </div>
          </section>
        </div>
      </main>
      <footer>
        <SiteLinks label="Footer" />
        <div className="footer-row">
          <span>© {new Date().getFullYear()} Selo</span>
          <span>Testnet only. Never send mainnet funds or share your seed phrase.</span>
          <button onClick={motion.toggle}>{motion.paused ? "Play animation" : "Pause animation"}</button>
          <a href={source} target="_blank" rel="noreferrer">GitHub <Arrow /></a>
        </div>
        <a href="#top" className="signature" aria-label="Back to top">Selo <img src="/selo.svg" alt="" width="64" height="54" /> Protocol</a>
      </footer>
    </div>
  );
}
