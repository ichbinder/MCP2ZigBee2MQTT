/**
 * Removes secrets from text before it is written anywhere (logs, error messages).
 */

// scheme://userinfo@ — the userinfo runs greedily up to the last "@" before the host, so
// passwords containing "@" or ":" are removed completely. "/", "?", "#" and whitespace must be
// percent-encoded inside userinfo, so they end the match.
// The lookbehind and the length limits keep this linear: without them a long run of letters
// (e.g. a hex value in a logged payload) makes the regex quadratic and blocks the event loop.
const URL_CREDENTIALS = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#]{0,1024}@/gi;

/** Shorter secrets are ignored, so a short or empty value cannot blank out ordinary text. */
export const MIN_SECRET_LENGTH = 4;

/** Replaces the user name and password of every URL in the text, e.g. `mqtt://***@host:1883`. */
export function redactUrlCredentials(text: string): string {
  return text.replace(URL_CREDENTIALS, '$1***@');
}

/** Replaces each given secret (if long enough) with `***`, then redacts URL credentials. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= MIN_SECRET_LENGTH) {
      result = result.split(secret).join('***');
    }
  }
  return redactUrlCredentials(result);
}
