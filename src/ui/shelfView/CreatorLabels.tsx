import { Fragment } from "react";
import { useUiText } from "../localization/UiLanguageProvider";
import { creatorRoleShort, entryCreators } from "../shelf/bookMetaDisplay";
import type { ShelfEntry } from "../shelf/types";

export function RolePills({ roles }: { roles?: string[] }) {
  const { t } = useUiText();
  return roles?.map(role => {
    const label = creatorRoleShort(role, t);
    return label && <span key={role} className="shelf-filter-role-pill">{label}</span>;
  });
}

export function CreatorLabels({ entry, text }: { entry: ShelfEntry; text: string }) {
  if (!entry.richMeta?.creators.some(c => c.role && c.role !== "aut")) return text;
  return entryCreators(entry).map(({ name, role }, i) => <Fragment key={i}>
    {i > 0 && " · "}{name}{role && <RolePills roles={[role]} />}
  </Fragment>);
}
