export interface InviteVCardInput {
  readonly displayName: string;
  readonly imessageAddress: string;
  readonly note: string;
  readonly avatarDataUrl: string | null;
}

function escapeVCardText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\r\n", "\\n")
    .replaceAll("\n", "\\n")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,");
}

export function renderInviteVCard(input: InviteVCardInput): string {
  const lines = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `FN:${escapeVCardText(input.displayName)}`,
    `N:;${escapeVCardText(input.displayName)};;;`,
  ];
  const addr = input.imessageAddress.trim();
  if (addr.includes("@")) {
    lines.push(`EMAIL;TYPE=INTERNET:${escapeVCardText(addr)}`);
  } else {
    lines.push(`TEL;TYPE=CELL:${escapeVCardText(addr)}`);
  }
  if (input.note.trim()) {
    lines.push(`NOTE:${escapeVCardText(input.note.trim())}`);
  }
  if (input.avatarDataUrl) {
    const match =
      /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/u.exec(
        input.avatarDataUrl,
      );
    if (match && match[1] && match[2]) {
      const type = match[1].toUpperCase();
      lines.push(`PHOTO;ENCODING=b;TYPE=${type}:${match[2]}`);
    }
  }
  lines.push("END:VCARD", "");
  return lines.join("\r\n");
}
