/** The setting for the keys of a shortcut: a list in Pi's key syntax, separated by spaces. */
import { Key, type KeyId } from "@earendil-works/pi-tui";

const oneOf = (keys: readonly string[]) =>
    `(?:${keys.map((key) => key.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|")})`;
const NAMED_KEYS = Object.values(Key).filter((key) => typeof key === "string");
const FUNCTION_KEYS = NAMED_KEYS.filter((key) => /^f\d+$/.test(key));
/** Shift with any other key still types a character. */
const SHIFT_KEYS = NAMED_KEYS.filter((key) => key.length > 1 && key !== Key.space);

/** A key that types or edits text needs a modifier, or it could no longer be used for that. */
const KEY =
    `(?:(?:shift\\+)?(?:ctrl|alt|super)\\+(?:(?:ctrl|shift|alt|super)\\+)*(?:[a-z0-9]|${oneOf(NAMED_KEYS)})` +
    `|shift\\+${oneOf(SHIFT_KEYS)}|${oneOf(FUNCTION_KEYS)})`;

/** Pi never reports a key it does not know, so a typo has to be caught when the setting is made. */
export const KEY_LIST_PATTERN = `^ *(?:${KEY}(?: +${KEY})*)? *$`;

export const parseKeyList = (keys: string): KeyId[] => keys.split(" ").filter(Boolean) as KeyId[];
