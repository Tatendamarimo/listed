/** Who runs a zone's nameservers, so instructions can name the right dashboard. */
const PROVIDERS: Array<[RegExp, string, string]> = [
  [/\.ns\.cloudflare\.com$/, "Cloudflare", "https://dash.cloudflare.com"],
  [/\.awsdns-\d+\./, "Amazon Route 53", "https://console.aws.amazon.com/route53/v2/hostedzones"],
  [/\.vercel-dns(-\d+)?\.com$/, "Vercel", "https://vercel.com/dashboard/domains"],
  [/\.registrar-servers\.com$/, "Namecheap", "https://ap.www.namecheap.com/domains/list/"],
  [/\.domaincontrol\.com$/, "GoDaddy", "https://dcc.godaddy.com/control/portfolio"],
  [/\.porkbun\.com$/, "Porkbun", "https://porkbun.com/account/domainsSpeedy"],
  [/\.digitalocean\.com$/, "DigitalOcean", "https://cloud.digitalocean.com/networking/domains"],
  [/\.nsone\.net$/, "NS1 (used by Netlify and others)", "https://app.netlify.com"],
  [/\.googledomains\.com$/, "Google Cloud DNS or Squarespace", "https://account.squarespace.com/domains"],
  [/\.squarespacedns\.com$/, "Squarespace", "https://account.squarespace.com/domains"],
  [/\.gandi\.net$/, "Gandi", "https://admin.gandi.net/domain"],
  [/\.hostinger\.com$|\.dns-parking\.com$/, "Hostinger", "https://hpanel.hostinger.com/domains"],
  [/\.hetzner\.(com|de)$|\.your-server\.de$/, "Hetzner", "https://dns.hetzner.com"],
  [/\.ui-dns\.(com|org|de|biz)$/, "IONOS", "https://my.ionos.com/domains"],
  [/\.ovh\.(net|ca)$/, "OVHcloud", "https://www.ovh.com/manager"],
  [/\.azure-dns\.(com|net|org|info)$/, "Azure DNS", "https://portal.azure.com"],
  [/\.dnsimple(-edge)?\.(com|net|org|io)$/, "DNSimple", "https://dnsimple.com/dashboard"],
  [/\.wixdns\.net$/, "Wix", "https://manage.wix.com/account/domains"],
];

export function identifyProvider(nameservers: string[]): { name: string; url: string } | undefined {
  for (const [pattern, name, url] of PROVIDERS) {
    if (nameservers.some((ns) => pattern.test(ns))) return { name, url };
  }
  return undefined;
}
