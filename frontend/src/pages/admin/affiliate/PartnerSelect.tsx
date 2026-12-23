import type { SelectHTMLAttributes } from "react";
import { SelectInput } from "../../../components/FormControls";

export interface PartnerOption {
  id: number;
  name?: string;
  email?: string;
}

export function PartnerSelect({
  partners,
  empty,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { partners: PartnerOption[]; empty: string }) {
  return (
    <SelectInput {...props}>
      <option value="">{empty}</option>
      {partners.map((partner) => (
        <option key={partner.id} value={String(partner.id)}>
          {partner.name || partner.email || partner.id}
        </option>
      ))}
    </SelectInput>
  );
}
