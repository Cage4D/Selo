import MinusSignIcon from "@hugeicons/core-free-icons/MinusSignIcon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import { Icon } from "./Icon";
import "./lots-input.css";

export const toLots = (value: string) => /^\d+$/.test(value) ? BigInt(value) : 0n;

export function LotsInput({ value, onChange, max, label = "Number of lots", id }: {
  value: string; onChange(value: string): void; max?: bigint; label?: string; id?: string;
}) {
  const n = toLots(value);
  const above = max !== undefined && n > max;
  const invalid = n < 1n || above;
  return (
    <div className="lot-stepper">
      <button type="button" aria-label="Decrease lots" disabled={n <= 1n}
        onClick={() => onChange(above ? max.toString() : String(n - 1n))}>
        <Icon icon={MinusSignIcon} size={16} />
      </button>
      <input type="number" inputMode="numeric" id={id} aria-label={label} aria-invalid={invalid}
        min={1} max={max?.toString()} step={1} value={value} onChange={e => onChange(e.target.value)} />
      <button type="button" aria-label="Increase lots" disabled={max !== undefined && n >= max}
        onClick={() => onChange(String(n + 1n))}>
        <Icon icon={PlusSignIcon} size={16} />
      </button>
    </div>
  );
}
