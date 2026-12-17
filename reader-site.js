const INTERNAL_HOST_SUFFIXES = [
  ".localhost", ".local", ".localdomain", ".internal", ".intranet",
  ".lan", ".home", ".home.arpa", ".corp",
];

function isReaderAllowedOn(url) {
  try {
    const { protocol, hostname: urlHostname } = new URL(url);
    if (protocol === "file:") return urlHostname === "";
    if (protocol !== "https:") return false;

    const hostname = urlHostname.replace(/\.$/, "");
    const isIpAddress = hostname.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(hostname);
    if (isIpAddress || !hostname.includes(".")) return false;
    if (INTERNAL_HOST_SUFFIXES.some(suffix => hostname.endsWith(suffix))) return false;

    return !hostname.endsWith(".go.kr")
      && hostname !== "mail.korea.kr"
      && hostname !== "kmmbox.korea.kr";
  } catch {
    return false;
  }
}
