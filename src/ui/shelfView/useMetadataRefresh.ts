import { useState } from "react";
import { nativeErrorText } from "../localization/nativeErrorText";
import { useUiText } from "../localization/UiLanguageProvider";

export function useMetadataRefresh(read?: () => Promise<number>, emptyMessage?: string) {
  const { t, tn } = useUiText();
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");
  const refresh = async () => {
    if (!read) return;
    setRefreshing(true);
    setMessage("");
    try {
      const count = await read();
      setMessage(!count && emptyMessage ? emptyMessage : tn("shelf.metadata.refreshed", count, { count }));
    } catch (error) {
      setMessage(nativeErrorText(error, t));
    } finally {
      setRefreshing(false);
    }
  };
  return { refresh, refreshing, message };
}
