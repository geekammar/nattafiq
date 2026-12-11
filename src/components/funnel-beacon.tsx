/**
 * FunnelBeacon — records one `group_viewed` funnel event when a
 * public group page mounts (B02 closure §8, C21). Renders nothing.
 * Mounted only for public groups (the endpoint rejects private /
 * suspended / unknown groups with a neutral NOT_FOUND, so mounting
 * it anywhere else would be pointless as well as leaky). Fires once
 * per mount; the server dedupes per event + group + actor + UTC day,
 * so remounts and React StrictMode double-effects cannot inflate
 * the count.
 */
"use client";

import { useEffect, useRef } from "react";
import { recordFunnelEvent } from "@/lib/funnel";

export default function FunnelBeacon({ groupId }: { groupId: string }) {
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    recordFunnelEvent(groupId, "group_viewed");
  }, [groupId]);
  return null;
}
