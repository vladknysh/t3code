import type { ProjectIconOverride, SidebarSpaceId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useState } from "react";
import { create } from "zustand";

import { changeSidebarSpaces, readSidebarSpaces } from "~/hooks/sidebarSpacesStore";
import { DialogWindow } from "../DialogWindow";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

// The thread group editor (name, icon, color, preview); the full Lucide set loads only here.
const GroupIconEditor = lazy(() => import("../ThreadGroupIconEditor"));

const useRequest = create<{ request: { spaceId: SidebarSpaceId; count: number } | null }>(() => ({
  request: null,
}));

/** Opens the Space's name and icon editor. `count` is the preview's thread count. */
export function openSpaceIconDialog(spaceId: SidebarSpaceId, count: number) {
  useRequest.setState({ request: { spaceId, count } });
}

export function SpaceIconDialogHost() {
  const request = useRequest((state) => state.request);
  if (request === null) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.spaceId} onWindowClosed={close}>
      <SpaceIconDialog spaceId={request.spaceId} count={request.count} close={close} />
    </DialogWindow>
  );
}

function SpaceIconDialog(props: { spaceId: SidebarSpaceId; count: number; close: () => void }) {
  const gt = useGT();
  const space = readSidebarSpaces().spaces.find((candidate) => candidate.id === props.spaceId);
  const [name, setName] = useState(space?.name ?? "");
  // Null while the picker's draft is not a valid icon; undefined means no icon.
  const [icon, setIcon] = useState<ProjectIconOverride | null | undefined>(space?.icon);
  if (space === undefined) return null;
  const save = () => {
    if (!name.trim() || icon === null) return;
    void changeSidebarSpaces({
      _tag: "update",
      spaceId: space.id,
      name: name.trim(),
      icon: icon ?? null,
    });
    props.close();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.close();
      }}
    >
      <DialogPopup className="sm:w-[34rem]">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <DialogHeader>
            <DialogTitle>{gt`Edit Space`}</DialogTitle>
            <DialogDescription>
              <T>The icon shows in place of the Space's color dot.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Suspense fallback={<div className="h-[34rem]" />}>
              <GroupIconEditor
                name={name}
                onNameChange={setName}
                fallbackName={space.name}
                icon={icon}
                onIconChange={setIcon}
                count={props.count}
              />
            </Suspense>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!name.trim() || icon === null}>
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
