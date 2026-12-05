import { forwardRef, type AnchorHTMLAttributes } from "react";

/** Map app routes to the static demo's hash views (#home, #rider, #admin); keep in-page anchors. */
export function toHash(href: string): string {
  if (href.startsWith("#")) return href;
  if (href.startsWith("/track/")) return "#rider";
  if (href.startsWith("/manager")) return "#admin";
  if (href === "/" || href === "") return "#home";
  return href;
}

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string | { pathname?: string } };

/** Stand-in for next/link in the static demo build. */
const Link = forwardRef<HTMLAnchorElement, Props>(function Link({ href, ...rest }, ref) {
  const h = typeof href === "string" ? href : (href.pathname ?? "/");
  return <a ref={ref} href={toHash(h)} {...rest} />;
});

export default Link;
