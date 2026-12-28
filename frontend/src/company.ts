const FORM = /\s+(sp\.\s*z\s*o\.\s?o\.(?:\s*sp\.\s?[jk]\.)?|S\.A\.|sp\.\s?[jkp]\.)$/i;

/** A company name whose legal form does not break in two at the end of a line ("sp. z o.o."). */
export const whole = (name: string) =>
  name.replace(FORM, (_, form: string) => (/^S/.test(form) && form.length < 5 ? "\u00a0" : " ") + form.replace(/\s+/g, "\u00a0"));

/** The same name right before a full stop: `sp. z o.o.` already ends with one. */
export const closing = (name: string) => whole(name).replace(/\.$/, "");
