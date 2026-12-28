export interface SwitchProps {
  id?: string;
  /** Says what the switch is for when no label stands beside it. */
  label?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

export function Switch({ id, label, checked, disabled, onChange }: SwitchProps) {
  return (
    <label className="toggle-switch">
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="toggle-slider" />
    </label>
  );
}

/** A labelled on/off switch with an optional line under the label. */
export function SwitchRow({ id, label, hint, ...props }: SwitchProps & { id: string; label: string; hint?: string }) {
  return (
    <div className="switch-row">
      <div>
        <label htmlFor={id} className="text-sm font-medium text-primary">
          {label}
        </label>
        {hint ? <div className="form-hint">{hint}</div> : null}
      </div>
      <Switch id={id} {...props} />
    </div>
  );
}
