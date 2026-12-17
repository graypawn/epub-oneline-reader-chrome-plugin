function isReaderAllowedOn(url) {
  try {
    const hostname = new URL(url).hostname.replace(/\.$/, "");
    return !hostname.endsWith(".go.kr")
      && hostname !== "mail.korea.kr"
      && hostname !== "kmmbox.korea.kr";
  } catch {
    return false;
  }
}
