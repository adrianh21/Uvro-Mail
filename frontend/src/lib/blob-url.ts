/** A blob: URL for base64 bytes of a known type. Revoke it when done. */
export function blobURL(base64: string | null | undefined, type: string): string {
  const bin = atob(base64 ?? "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type }));
}
