(() => {
  "use strict";

  function storage(kind,seed) {
    const active=adaptiveLayouts(`p8:${kind}:${seed}`);
    const prior=adaptiveLayouts(`${kind==="frontier"?"p3":"p5"}:${kind}:${seed}`);
    return {read:async()=>(await active.read())??prior.read(),save:value=>active.save(value)};
  }

  function create({root,blocked,confirm}) {
    const dialog=document.createElement("dialog");
    dialog.id="p8-demolition-dialog";
    dialog.setAttribute("aria-labelledby","p8-demolition-title");
    const title=document.createElement("h2");
    title.id="p8-demolition-title";
    title.textContent="Снести постройку?";
    const description=document.createElement("p");
    description.id="p8-demolition-description";
    dialog.setAttribute("aria-describedby",description.id);
    const form=document.createElement("form");
    form.method="dialog";
    const cancel=document.createElement("button");
    cancel.type="submit";
    cancel.value="cancel";
    cancel.textContent="Отмена";
    cancel.autofocus=true;
    const remove=document.createElement("button");
    remove.type="submit";
    remove.value="remove";
    remove.id="p8-confirm-demolition";
    remove.textContent="Снести";
    form.append(cancel,remove);
    dialog.append(title,description,form);
    root.append(dialog);
    let pending=null;

    dialog.addEventListener("close",()=>{
      const request=pending;
      pending=null;
      if (!request) return;
      blocked(false);
      if (dialog.returnValue==="remove") confirm(request);
      else request.opener?.focus();
    });
    return {
      open(placement,revision) {
        if (dialog.open) return;
        pending={id:placement.id,revision,opener:document.activeElement};
        description.textContent=`«${placement.name}» будет убрана с карты. Клетки вне обзора остальных сооружений скроются.`;
        dialog.returnValue="cancel";
        dialog.showModal();
        blocked(true);
        cancel.focus();
      },
    };
  }

  globalThis.CitadelDemolition={storage,create};
})();
