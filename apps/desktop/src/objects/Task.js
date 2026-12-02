import { v4 } from "uuid";
import Category from "./Category";
import Mutatable from "./Mutatable";
import Subtask from "./Subtask";

class Task extends Mutatable {
  constructor(title, dueDate, repeatPeriod = null) {
    super({
      tid: "id",
      created_at: "createdAt",
      due_date: "dueDate",
      title: "title",
      memo: "memo",
      done: "done",
      done_at: "doneAt",
      categories: "categories",
      repeat_period: "repeatPeriod",
      repeat_start_at: "repeatStartAt",
      important: "important",
      // Periods (#109): the start is start_offset ms before the due (startDate below); the
      // per-task alerts are "on", "off" or null (follow the settings).
      start_offset: "startOffset",
      alert_start: "alertStart",
      alert_end: "alertEnd",
      // Photos (#114): [{id, mime, width, height, size, name, added_at, expired_at?}] as main sends
      // them (no keys). Sent back as is, main takes them by id (a restore) or by quick-add stage
      // ({stage: stageId}, a new task's staged photos).
      photos: "photos",
    });

    this.id = v4();
    this.createdAt = new Date();
    this.doneAt = null;
    this.dueDate = dueDate;

    this.title = title;
    this.memo = "";
    this.done = false;
    this.subtasks = {};
    this.categories = {};
    this.repeatPeriod = repeatPeriod;
    this.repeatStartAt = dueDate;
    // Starred ("중요", #97); a row without the field is not starred.
    this.important = false;
    this.startOffset = 0;
    this.startDate = null;
    this.alertStart = null;
    this.alertEnd = null;
    this.photos = [];

    this.next = null;
    this.prev = null;
  }

  fulfilled() {
    this.done = true;
  }

  addSubtask(subtask) {
    if (!(subtask instanceof Subtask)) {
      console.error("invalid subtask", subtask);
      return;
    }
    this.subtasks[subtask.id] = subtask;
  }

  deleteSubtask(sid) {
    delete this.subtasks[sid];
  }

  addCategory(category) {
    if (!(category instanceof Category)) {
      console.error("invalid category", category);
      console.log(this);
      return;
    }
    this.categories[category.id] = true;
  }

  deleteCategory(cid) {
    delete this.categories[cid];
  }

  getTimeProgress() {
    if (!this.createdAt || !this.dueDate) {
      return 0;
    }

    const dueDate = new Date(this.dueDate);
    const createdAt = new Date(this.createdAt);

    const now = new Date();
    const total = dueDate.getTime() - createdAt.getTime();
    const passed = now.getTime() - createdAt.getTime();
    let prog = passed / total;
    return prog > 1 || prog < 0 ? 1 : prog;
  }

  getRemainTime() {
    if (!this.createdAt || !this.dueDate) {
      return 0;
    }

    const dueDate = new Date(this.dueDate);
    const now = new Date();

    const remain = dueDate.getTime() - now.getTime();
    return remain < 0 ? 0 : remain;
  }

  getSubTaskCount() {
    return Object.keys(this.subtasks).length;
  }

  getFulfilledSubTaskCount() {
    return Object.values(this.subtasks).filter((subtask) => subtask.done)
      .length;
  }

  static fromEntity(entity) {
    const ctx = super.fromEntity(entity);
    if (ctx.repeatPeriod === "") {
      ctx.repeatPeriod = null;
    }
    ctx.important = ctx.important === true;
    // The period start as ms, or null (no due, no offset, or one that does not fit, #109).
    const due = Number(entity?.due_date) || 0, offset = entity?.start_offset;
    ctx.startOffset = Number.isSafeInteger(offset) && offset > 0 && offset < due ? offset : 0;
    ctx.startDate = ctx.startOffset ? due - ctx.startOffset : null;
    for (const key of ["alertStart", "alertEnd"]) if (ctx[key] !== "on" && ctx[key] !== "off") ctx[key] = null;
    ctx.photos = Array.isArray(entity?.photos) ? entity.photos.filter((p) => p && typeof p.id === "string") : [];
    // 마지막 수정 in the detail panel (#102). Only E2EE rows carry it; kept out of the entityMap
    // so it is never sent back.
    ctx.updatedAt = entity?.updated_at > 0 ? new Date(entity.updated_at) : null;
    return ctx;
  }

  static fromObject(obj) {
    const ctx = new Task();
    for (let key in obj) {
      if (key === "subtasks") {
        ctx.subtasks = { ...obj?.subtasks };
      } else {
        ctx[key] = obj[key];
      }
    }
    return ctx;
  }
}

export default Task;
