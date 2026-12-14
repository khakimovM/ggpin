import { Select } from '@repo/ui';

interface Props {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}

/**
 * The "Key: Value ⌄" dropdown filter of the design: the shared listbox dropdown (arrows,
 * typeahead, Escape; drawn in the panel's own look in both themes, unlike a native select).
 */
export function SelectFilter({ label, value, options, onChange }: Props) {
  return (
    <Select
      variant="filter"
      prefix={label}
      value={value}
      options={options}
      onValueChange={onChange}
    />
  );
}
