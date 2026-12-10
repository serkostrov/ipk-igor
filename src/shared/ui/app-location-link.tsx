import {
  forwardRef,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import { cn } from "@/shared/lib/cn";
import {
  menuIdToLocation,
  recordLocation,
  toPath,
  useAppNavigate,
  type AppLocation,
} from "@/shared/lib/navigation";

/** True when the browser should handle the click (new tab, download, etc.). */
function isModifiedClick(
  event: Pick<
    MouseEvent,
    "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"
  >,
): boolean {
  return (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  );
}

export type AppLocationLinkProps = Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  "href"
> & {
  location: AppLocation;
  /**
   * Left-click without modifiers. Default: SPA `go(location)`.
   * Use to preserve special cases (internal edit dialog, ACL gates).
   */
  onNavigate?: () => void;
  children?: ReactNode;
};

/**
 * In-app link with a real `href` so middle-click / “Open in new tab” work.
 * Plain left-click stays in the SPA via `useAppNavigate` (or `onNavigate`).
 */
export const AppLocationLink = forwardRef<
  HTMLAnchorElement,
  AppLocationLinkProps
>(function AppLocationLink(
  { location, onNavigate, onClick, className, children, ...rest },
  ref,
) {
  const { go } = useAppNavigate();
  const href = toPath(location);

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (isModifiedClick(event)) return;
    event.preventDefault();
    if (onNavigate) {
      onNavigate();
      return;
    }
    go(location);
  }

  return (
    <a
      ref={ref}
      href={href}
      className={cn(className)}
      onClick={handleClick}
      {...rest}
    >
      {children}
    </a>
  );
});

export type RecordLinkProps = Omit<
  AppLocationLinkProps,
  "location" | "children"
> & {
  entityId: string;
  recordId: string;
  tabId?: string;
  children?: ReactNode;
};

/** Link to an entity record card. */
export const RecordLink = forwardRef<HTMLAnchorElement, RecordLinkProps>(
  function RecordLink({ entityId, recordId, tabId, children, ...rest }, ref) {
    return (
      <AppLocationLink
        ref={ref}
        location={recordLocation(entityId, recordId, tabId)}
        {...rest}
      >
        {children}
      </AppLocationLink>
    );
  },
);

export type MenuLinkProps = Omit<
  AppLocationLinkProps,
  "location" | "children"
> & {
  menuId: string;
  children?: ReactNode;
};

/** Link to a sidebar menu destination. */
export const MenuLink = forwardRef<HTMLAnchorElement, MenuLinkProps>(
  function MenuLink({ menuId, children, ...rest }, ref) {
    return (
      <AppLocationLink ref={ref} location={menuIdToLocation(menuId)} {...rest}>
        {children}
      </AppLocationLink>
    );
  },
);
