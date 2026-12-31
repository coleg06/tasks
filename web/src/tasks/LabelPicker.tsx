import { customizationColor } from '../../../shared/project-customization';
import { useLabels } from '../api/customization';
export function LabelPicker({
  value,
  onChange,
  workspaceKey,
  disabled = false,
}: {
  value: number[];
  onChange: (ids: number[]) => void;
  workspaceKey?: string | undefined;
  disabled?: boolean;
}) {
  const labels = useLabels();
  return (
    <fieldset className="label-picker" disabled={disabled}>
      <legend className="sr-only">Labels</legend>
      {(labels.data ?? [])
        .filter((l) => !workspaceKey || l.workspaceKey === workspaceKey)
        .map((l) => (
          <label
            key={l.id}
            style={{
              display: 'inline-flex',
              gap: 6,
              marginRight: 12,
              color: customizationColor(l.color),
            }}
          >
            <input
              type="checkbox"
              checked={value.includes(l.id)}
              onChange={() =>
                onChange(
                  value.includes(l.id) ? value.filter((id) => id !== l.id) : [...value, l.id],
                )
              }
            />
            {l.name}
          </label>
        ))}
      {!labels.data?.length ? (
        <small className="label-picker-empty">Create labels in the sidebar.</small>
      ) : null}
    </fieldset>
  );
}
