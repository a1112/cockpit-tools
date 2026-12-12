import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import "./SingleSelectDropdown.css";

export interface SingleSelectOption {
  value: string;
  label: string;
}

interface SingleSelectDropdownProps {
  value: string;
  options: SingleSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  menuClassName?: string;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  menuPlacement?: "down" | "up";
  menuWidth?: number;
  menuMaxHeight?: number;
}

function getMenuOptions(menu: HTMLDivElement) {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="option"]'));
}

function focusMenuOption(menu: HTMLDivElement, option?: HTMLButtonElement) {
  if (!option) {
    menu.focus({ preventScroll: true });
    return;
  }

  option.focus({ preventScroll: true });
  const menuTop = menu.getBoundingClientRect().top + menu.clientTop;
  const menuBottom = menuTop + menu.clientHeight;
  const { top, bottom } = option.getBoundingClientRect();
  if (top < menuTop) menu.scrollTop += top - menuTop;
  else if (bottom > menuBottom) menu.scrollTop += bottom - menuBottom;
}

export function SingleSelectDropdown({
  value,
  options,
  onChange,
  className,
  menuClassName,
  disabled = false,
  ariaLabel,
  placeholder,
  menuPlacement = "down",
  menuWidth,
  menuMaxHeight = 280,
}: SingleSelectDropdownProps) {
  const { t } = useTranslation();
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const focusOnOpen = useRef<"first" | "last" | null>(null);
  const lastMenuFocus = useRef<HTMLElement | null>(null);
  const expanded = open && !disabled;
  const menuRendered = expanded && menuStyle !== null;
  const selectedIndex = options.findIndex((option) => option.value === value);
  const currentLabel = options[selectedIndex]?.label ?? placeholder ?? "";

  const closeMenu = useCallback((restoreFocus = false) => {
    focusOnOpen.current = null;
    lastMenuFocus.current = null;
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!expanded) return;

    const updateMenuPosition = (event?: Event) => {
      if (
        event?.type === "scroll" &&
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      ) return;
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = menuWidth ? Math.max(rect.width, menuWidth) : rect.width;
      const left = Math.min(
        rect.left,
        Math.max(12, window.innerWidth - width - 12),
      );
      if (menuPlacement === "up") {
        const availableHeight = Math.max(160, rect.top - 20);
        setMenuStyle({
          bottom: window.innerHeight - rect.top + 10,
          left,
          width,
          maxHeight: Math.min(menuMaxHeight, availableHeight),
        });
        return;
      }

      const availableHeight = Math.max(160, window.innerHeight - rect.bottom - 20);
      setMenuStyle({
        top: rect.bottom + 10,
        left,
        width,
        maxHeight: Math.min(menuMaxHeight, availableHeight),
      });
    };

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      closeMenu();
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if (
        target instanceof Node &&
        target !== document.body &&
        !rootRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    };

    updateMenuPosition();
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape, true);
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape, true);
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [closeMenu, expanded, menuMaxHeight, menuPlacement, menuWidth]);

  useEffect(() => {
    if (disabled) closeMenu();
  }, [closeMenu, disabled]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menuRendered || !menu) return;
    const initial = focusOnOpen.current;
    const focusedOptionRemoved = lastMenuFocus.current &&
      !menu.contains(lastMenuFocus.current) && document.activeElement === document.body;
    const optionsBecameAvailable = document.activeElement === menu && options.length > 0;
    if (!initial && !focusedOptionRemoved && !optionsBecameAvailable) return;

    focusOnOpen.current = null;
    const buttons = getMenuOptions(menu);
    const edge = initial === "last" ? buttons.length - 1 : 0;
    const index = selectedIndex >= 0 ? selectedIndex : edge;
    focusMenuOption(menu, buttons[index]);
  }, [menuRendered, options, selectedIndex]);

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || event.defaultPrevented) return;
    if (event.key === "Tab" && expanded) closeMenu();
    const opensMenu = event.key === "ArrowDown" || event.key === "ArrowUp";
    const jumpsToEdge = expanded && (event.key === "Home" || event.key === "End");
    if (!opensMenu && !jumpsToEdge) return;

    event.preventDefault();
    event.stopPropagation();
    const last = event.key === "ArrowUp" || event.key === "End";
    const menu = menuRef.current;
    if (menu) {
      const buttons = getMenuOptions(menu);
      const edge = last ? buttons.length - 1 : 0;
      const index = !jumpsToEdge && selectedIndex >= 0 ? selectedIndex : edge;
      focusMenuOption(menu, buttons[index]);
    } else {
      focusOnOpen.current = last ? "last" : "first";
      setOpen(true);
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      // Continue normal Tab order from the trigger, not from the end of the portal.
      closeMenu(true);
      return;
    }
    if (event.key === "Enter" && event.repeat) {
      event.preventDefault();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;

    event.preventDefault();
    event.stopPropagation();
    const menu = event.currentTarget;
    const buttons = getMenuOptions(menu);
    const current = buttons.findIndex((button) => button === document.activeElement);
    const last = buttons.length - 1;
    let next: number;
    switch (event.key) {
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      case "ArrowUp":
        next = current < 0 ? last : Math.max(0, current - 1);
        break;
      default:
        next = Math.min(last, current + 1);
    }
    focusMenuOption(menu, buttons[next]);
  };

  return (
    <div
      ref={rootRef}
      className={[
        "single-select-dropdown",
        disabled ? "disabled" : "",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <button
        ref={triggerRef}
        type="button"
        id={`${menuId}-trigger`}
        className={`single-select-dropdown-trigger${expanded ? " open" : ""}`}
        aria-label={ariaLabel}
        aria-describedby={ariaLabel && currentLabel ? `${menuId}-value` : undefined}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={menuRendered ? menuId : undefined}
        onKeyDown={handleTriggerKeyDown}
        onClick={(event) => {
          if (disabled) return;
          if (expanded) {
            closeMenu();
          } else {
            // Keyboard and assistive-technology clicks have no pointer click count.
            focusOnOpen.current = event.detail === 0 ? "first" : null;
            setOpen(true);
          }
        }}
        disabled={disabled}
      >
        <span id={`${menuId}-value`} className="single-select-dropdown-value" title={currentLabel}>
          {currentLabel}
        </span>
        <span className="single-select-dropdown-arrow">
          <ChevronDown size={16} />
        </span>
      </button>

      {expanded && menuStyle
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              className={[
                "single-select-dropdown-menu",
                menuClassName ?? "",
              ]
                .filter(Boolean)
                .join(" ")}
              style={{
                position: "fixed",
                top: menuStyle.top !== undefined ? `${menuStyle.top}px` : "auto",
                bottom: menuStyle.bottom !== undefined ? `${menuStyle.bottom}px` : "auto",
                left: `${menuStyle.left}px`,
                width: `${menuStyle.width}px`,
                maxHeight: `${menuStyle.maxHeight}px`,
                zIndex: 11000,
              }}
              role="listbox"
              aria-label={ariaLabel}
              aria-labelledby={ariaLabel ? undefined : `${menuId}-trigger`}
              aria-describedby={options.length === 0 ? `${menuId}-empty` : undefined}
              tabIndex={-1}
              onKeyDown={handleMenuKeyDown}
              onFocus={(event) => {
                lastMenuFocus.current = event.target;
              }}
            >
              {options.length === 0 && (
                <div id={`${menuId}-empty`} className="single-select-dropdown-empty">
                  {t("common.noOptions", "No options available")}
                </div>
              )}
              {options.map((option) => {
                const active = option.value === value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={`single-select-dropdown-item${active ? " active" : ""}`}
                    onClick={() => {
                      closeMenu(true);
                      onChange(option.value);
                    }}
                    role="option"
                    aria-selected={active}
                    tabIndex={-1}
                  >
                    <span
                      className="single-select-dropdown-item-label"
                      title={option.label}
                    >
                      {option.label}
                    </span>
                    <span className="single-select-dropdown-item-check">
                      {active ? <Check size={15} /> : null}
                    </span>
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
