import { useAtomValue } from "@effect/atom-react";
import {
  type KeybindingCommand,
  type QuickList,
  type QuickListItem,
  quickListOpenCommand,
} from "@t3tools/contracts";
import { formatKeybindingShortcut, parseKeybindingShortcut } from "@t3tools/shared/keybindings";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  KeyboardIcon,
  MessageSquareTextIcon,
  MinusIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { type KeyboardEvent, useState } from "react";

import { useQuickLists } from "../../hooks/useQuickLists";
import { formatShortcutLabel } from "../../keybindings";
import { cn } from "../../lib/utils";
import { nextQuickListId } from "../../quickLists";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import {
  buildKeybindingCommandOptions,
  commandLabel,
  commandMatchesQuery,
  keybindingFromKeyboardEvent,
} from "./KeybindingsSettings.logic";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

function ShortcutKbd({ value }: { readonly value: string | null }) {
  const shortcut = value ? parseKeybindingShortcut(value) : null;
  return shortcut ? <Kbd>{formatShortcutLabel(shortcut)}</Kbd> : null;
}

/**
 * Settings → Quick lists: create, rename, describe, bind and delete quick lists, and add, reorder
 * and remove their commands, prompts and separators. Agents do the same with the t3_quick_list_*
 * MCP tools; ⌘K actions without a keybinding command are added from the palette's list view.
 */
export function QuickListsSettingsPanel({ list: initialListId }: { readonly list?: string }) {
  const gt = useGT();
  const quickLists = useQuickLists();
  const [selectedId, setSelectedId] = useState<string | null>(initialListId ?? null);
  const selected =
    quickLists.lists.find((list) => list.id === selectedId) ?? quickLists.lists[0] ?? null;

  const create = async () => {
    const title = gt`New quick list`;
    const list: QuickList = { id: nextQuickListId(title, quickLists.lists), title, items: [] };
    if (await quickLists.saveList(list)) setSelectedId(list.id);
  };

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="quick-lists"
        title={gt`Quick lists`}
        icon={<ZapIcon className="size-4" />}
        description={gt`Your own menus of commands and prompts. Give one a shortcut, press it anywhere, then pick a row or press ⌘1 to ⌘9.`}
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={quickLists.environmentId === null}
            onClick={() => void create()}
          >
            <PlusIcon />
            <T>New quick list</T>
          </Button>
        }
      >
        {selected === null ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">
            <T>No quick lists yet. Create one, or ask an agent to make one for you.</T>
          </p>
        ) : (
          <div className="grid gap-4 p-3 sm:grid-cols-[13rem_minmax(0,1fr)] sm:p-4">
            <ul className="flex flex-col gap-1" aria-label={gt`Quick lists`}>
              {quickLists.lists.map((list) => (
                <li key={list.id}>
                  <button
                    type="button"
                    aria-current={list.id === selected.id}
                    onClick={() => setSelectedId(list.id)}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent",
                      list.id === selected.id && "bg-accent font-medium",
                    )}
                  >
                    <span className="min-w-0 truncate">{list.title}</span>
                    <ShortcutKbd value={quickLists.shortcutFor(list.id)} />
                  </button>
                </li>
              ))}
            </ul>
            <QuickListEditor
              key={selected.id}
              list={selected}
              shortcut={quickLists.shortcutFor(selected.id)}
              quickLists={quickLists}
            />
          </div>
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function QuickListEditor({
  list,
  shortcut,
  quickLists,
}: {
  readonly list: QuickList;
  readonly shortcut: string | null;
  readonly quickLists: ReturnType<typeof useQuickLists>;
}) {
  const gt = useGT();
  const m = useMessages();
  const [title, setTitle] = useState(list.title);
  const [description, setDescription] = useState(list.description ?? "");
  const [items, setItems] = useState<ReadonlyArray<QuickListItem>>(list.items);
  const [shortcutDraft, setShortcutDraft] = useState(shortcut ?? "");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  // Other commands on the same keys; the later binding wins, so say which ones it shadows.
  const conflicts = shortcutDraft
    ? [
        ...new Set(
          keybindings
            .filter(
              (rule) =>
                rule.command !== quickListOpenCommand(list.id) &&
                formatKeybindingShortcut(rule.shortcut) === shortcutDraft,
            )
            .map((rule) => commandLabel(rule.command, m)),
        ),
      ]
    : [];
  const [saving, setSaving] = useState(false);

  const draft: QuickList = {
    id: list.id,
    title: title.trim(),
    ...(description.trim() ? { description: description.trim() } : {}),
    items,
  };
  const listChanged = JSON.stringify(draft) !== JSON.stringify(list);
  const shortcutChanged = (shortcutDraft || null) !== shortcut;
  const dirty = listChanged || shortcutChanged;

  const save = async () => {
    if (draft.title.length === 0) return;
    setSaving(true);
    const saved = !listChanged || (await quickLists.saveList(draft));
    if (saved && shortcutChanged) await quickLists.setShortcut(list.id, shortcutDraft || null);
    setSaving(false);
  };

  const captureShortcut = (event: KeyboardEvent<HTMLInputElement>) => {
    const hasModifier = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;
    if (event.key === "Tab" || (event.key === "Escape" && !hasModifier)) return;
    event.preventDefault();
    event.stopPropagation();
    if ((event.key === "Backspace" || event.key === "Delete") && !hasModifier) {
      setShortcutDraft("");
      return;
    }
    const next = keybindingFromKeyboardEvent(event, navigator.platform, { layoutCharacter: true });
    if (next) setShortcutDraft(next);
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    setItems(next);
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="quick-list-title">
            <T>Name</T>
          </Label>
          <Input
            id="quick-list-title"
            value={title}
            maxLength={64}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="quick-list-shortcut">
            <T>Shortcut</T>
          </Label>
          <Input
            id="quick-list-shortcut"
            data-keybinding-capture=""
            placeholder={gt`Press shortcut`}
            value={shortcutDraft}
            readOnly
            onKeyDown={captureShortcut}
          />
          {conflicts.length > 0 ? (
            <p className="text-xs text-warning">
              {gt`Also bound to ${{ commands: conflicts.join(", ") }}. Some screens may run that instead.`}
            </p>
          ) : null}
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="quick-list-description">
            <T>Description (optional)</T>
          </Label>
          <Input
            id="quick-list-description"
            value={description}
            maxLength={200}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label>
          <T>Items</T>
        </Label>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>Empty. Add a command, a prompt or a separator below.</T>
          </p>
        ) : (
          <ol className="flex flex-col divide-y rounded-md border">
            {items.map((item, index) => (
              // Items have no ids; an index key is right because rows hold no state of their own.
              // oxlint-disable-next-line react/no-array-index-key
              <li key={index} className="flex items-center gap-2 px-2 py-1.5 text-sm">
                <QuickListItemLabel item={item} />
                <span className="ms-auto flex shrink-0 items-center">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Move up`}
                    disabled={index === 0}
                    onClick={() => move(index, index - 1)}
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Move down`}
                    disabled={index === items.length - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    <ArrowDownIcon />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost-destructive"
                    aria-label={gt`Remove`}
                    onClick={() => setItems(items.filter((_, at) => at !== index))}
                  >
                    <XIcon />
                  </Button>
                </span>
              </li>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <AddCommandButton
            onAdd={(command) => setItems([...items, { kind: "command", command }])}
          />
          <AddPromptButton
            onAdd={(prompt) => setItems([...items, { kind: "prompt", ...prompt }])}
          />
          <Button
            size="xs"
            variant="outline"
            onClick={() => setItems([...items, { kind: "separator" }])}
          >
            <MinusIcon />
            <T>Add separator</T>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          <T>
            To add a ⌘K action that has no shortcut command, such as Restart agent session, open
            this list from ⌘K and choose Add command.
          </T>
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        {confirmingDelete ? (
          <span className="flex items-center gap-2">
            <Button
              size="xs"
              variant="destructive"
              onClick={() => void quickLists.deleteList(list.id)}
            >
              {gt`Delete ${{ title: list.title }}`}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setConfirmingDelete(false)}>
              <T>Cancel</T>
            </Button>
          </span>
        ) : (
          <Button size="xs" variant="ghost-destructive" onClick={() => setConfirmingDelete(true)}>
            <Trash2Icon />
            <T>Delete list</T>
          </Button>
        )}
        <Button
          size="xs"
          disabled={!dirty || saving || draft.title.length === 0}
          onClick={() => void save()}
        >
          <T>Save</T>
        </Button>
      </div>
    </div>
  );
}

function QuickListItemLabel({ item }: { readonly item: QuickListItem }) {
  const m = useMessages();
  switch (item.kind) {
    case "command":
      return (
        <span className="flex min-w-0 items-center gap-2">
          <KeyboardIcon className="size-4 shrink-0 text-icon-muted" />
          <span className="truncate">{commandLabel(item.command, m)}</span>
        </span>
      );
    case "action":
      return (
        <span className="flex min-w-0 items-center gap-2">
          <ZapIcon className="size-4 shrink-0 text-icon-muted" />
          <span className="truncate">{item.title}</span>
        </span>
      );
    case "prompt":
      return (
        <span className="flex min-w-0 items-center gap-2">
          <MessageSquareTextIcon className="size-4 shrink-0 text-icon-muted" />
          <span className="shrink-0">{item.title}</span>
          <span className="truncate text-muted-foreground">{item.text}</span>
        </span>
      );
    case "separator":
      return <span className="h-px flex-1 bg-border" aria-hidden />;
  }
}

function AddCommandButton({ onAdd }: { readonly onAdd: (command: KeybindingCommand) => void }) {
  const gt = useGT();
  const m = useMessages();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const options = buildKeybindingCommandOptions(keybindings, m);
  return (
    <Combobox<KeybindingCommand>
      items={options}
      itemToStringLabel={(command) => commandLabel(command, m)}
      filter={(command, query) => commandMatchesQuery(command, query, m)}
      autoHighlight
      value={null}
      onValueChange={(value) => value && onAdd(value)}
    >
      <ComboboxTrigger aria-label={gt`Add command`} render={<Button size="xs" variant="outline" />}>
        <KeyboardIcon />
        <T>Add command</T>
      </ComboboxTrigger>
      <ComboboxPopup aria-label={gt`Add command`} className="w-96">
        <ComboboxSearchInput
          autoFocus
          placeholder={gt({ context: "search field placeholder" })`Search`}
          aria-label={gt({ context: "search field placeholder" })`Search`}
        />
        <ComboboxEmpty>{gt`No results found.`}</ComboboxEmpty>
        <ComboboxList>
          {(command: KeybindingCommand) => (
            <ComboboxItem key={command} value={command}>
              {commandLabel(command, m)}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

function AddPromptButton({
  onAdd,
}: {
  readonly onAdd: (prompt: { readonly title: string; readonly text: string }) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  if (!open) {
    return (
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        <MessageSquareTextIcon />
        <T>Add prompt</T>
      </Button>
    );
  }
  const close = () => {
    setOpen(false);
    setTitle("");
    setText("");
  };
  return (
    <div className="flex w-full flex-col gap-2 rounded-md border p-2">
      <Input
        aria-label={gt`Prompt name`}
        placeholder={gt`Prompt name, such as Review this diff`}
        value={title}
        maxLength={64}
        autoFocus
        onChange={(event) => setTitle(event.target.value)}
      />
      <Textarea
        aria-label={gt`Prompt text`}
        placeholder={gt`The text that goes into the composer`}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <span className="flex justify-end gap-2">
        <Button size="xs" variant="ghost" onClick={close}>
          <T>Cancel</T>
        </Button>
        <Button
          size="xs"
          disabled={!title.trim() || !text.trim()}
          onClick={() => {
            onAdd({ title: title.trim(), text: text.trim() });
            close();
          }}
        >
          <T>Add</T>
        </Button>
      </span>
    </div>
  );
}
