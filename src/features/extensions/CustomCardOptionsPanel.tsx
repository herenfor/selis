import type { CardCustomOptionValues, CardOptionSpec, CardOptionValue } from "./types";
import "./extensions.css";

interface CustomCardOptionsPanelProps {
  readonly specs: readonly CardOptionSpec[];
  readonly values: Readonly<CardCustomOptionValues>;
  readonly onChange: (key: string, value: CardOptionValue) => void;
}

/**
 * Renders manifest-declared custom template options inside ShareSheet / ReviewShareSheet.
 */
export function CustomCardOptionsPanel({ specs, values, onChange }: CustomCardOptionsPanelProps) {
  if (!specs.length) return null;
  return (
    <div className="ext-card-options">
      {specs.map((spec) => {
        const val = values[spec.key] ?? spec.default;
        if (spec.type === "boolean") {
          return (
            <label key={spec.key} className="ext-card-opt-row is-toggle">
              <span className="ext-card-opt-label">{spec.label}</span>
              <input
                type="checkbox"
                checked={Boolean(val)}
                onChange={(e) => onChange(spec.key, e.target.checked)}
              />
            </label>
          );
        }
        if (spec.type === "color") {
          return (
            <label key={spec.key} className="ext-card-opt-row">
              <span className="ext-card-opt-label">{spec.label}</span>
              <input
                type="color"
                className="ext-card-opt-color"
                value={typeof val === "string" ? val : String(spec.default)}
                onChange={(e) => onChange(spec.key, e.target.value)}
              />
            </label>
          );
        }
        if (spec.type === "select" && spec.choices) {
          return (
            <label key={spec.key} className="ext-card-opt-row is-stacked">
              <span className="ext-card-opt-label">{spec.label}</span>
              <select
                className="ext-card-opt-select"
                value={String(val)}
                onChange={(e) => onChange(spec.key, e.target.value)}
              >
                {spec.choices.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          );
        }
        if (spec.type === "range") {
          return (
            <label key={spec.key} className="ext-card-opt-row is-stacked">
              <span className="ext-card-opt-head">
                <span className="ext-card-opt-label">{spec.label}</span>
                <span className="ext-card-opt-val">{String(val)}</span>
              </span>
              <input
                type="range"
                min={spec.min ?? 0}
                max={spec.max ?? 100}
                step={spec.step ?? 1}
                value={Number(val)}
                onChange={(e) => onChange(spec.key, Number(e.target.value))}
              />
            </label>
          );
        }
        return (
          <label key={spec.key} className="ext-card-opt-row is-stacked">
            <span className="ext-card-opt-label">{spec.label}</span>
            <input
              type="text"
              className="ext-card-opt-input"
              value={String(val)}
              maxLength={48}
              onChange={(e) => onChange(spec.key, e.target.value)}
            />
          </label>
        );
      })}
    </div>
  );
}
