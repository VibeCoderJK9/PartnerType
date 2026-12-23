import { ApiError } from "../../../api/client";
import type { useI18n } from "../../../i18n";
import { errorText } from "../settings/shared";

type Translate = ReturnType<typeof useI18n>["t"];

/** The dictionary's text for a key, or the fallback for a key it does not have. */
function known(t: Translate, key: string, fallback: string) {
  const text = t(key);
  return text === key ? fallback : text;
}

export const eventLabel = (t: Translate, type: string) => known(t, `wh_event_${type.replaceAll(".", "_")}`, type);

/** Why a delivery did not land, from the code the server stored. */
export const reasonText = (t: Translate, code: string) => known(t, `wh_error_${code}`, code);

/** A refused request, in the dictionary's words when it carries a known code. */
export function refusalText(t: Translate, err: unknown) {
  const text = errorText(err, t("wh_save_failed"));
  return err instanceof ApiError && err.code ? known(t, `wh_error_${err.code}`, text) : text;
}
