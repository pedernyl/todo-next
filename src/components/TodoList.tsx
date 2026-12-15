"use client";
import React from "react";
import { useSession } from "next-auth/react";
import type { Todo, userId, Category } from "../../types";
import AddTodo from "./AddTodo";
import { API_PATHS } from "../constants/api/apiPaths";
import { GLOBAL } from "../constants/global/global";
import { TODO_LIST_IDS, TODO_LIST_TEXT } from "../constants/todo/TodoList";
import { useCategoriesActions, useCategoriesData } from "../context/CategoriesContext";
import {
  rectIntersection,
  DndContext,
  DragEndEvent,
  DragOverEvent,
  DragOverlay,
  DragStartEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";


import { useGlobalBlockingLoader } from "../context/GlobalBlockingLoaderContext";
interface TodoListProps {
  initialTodos: Todo[];
  selectedCategory?: Category | string | null;
  showCompleted: boolean;
  handleToggleShowCompleted: () => void;
  onCategorySelect: (category: Category) => void;
}

interface TodoTreeNode extends Todo {
  children: TodoTreeNode[];
}

type ReorderComputation = {
  nextTodos: Todo[];
  updates: Array<{ id: string; sort_index: number }>;
  scope: {
    parent_todo: string | null;
    completed: boolean;
    category_id?: string | null;
  };
};

type DropPosition = "before" | "after";

export function resolveDropPosition(
  overMiddleY: number | null,
  activeMiddleY: number | null,
  deltaY: number
): DropPosition {
  if (overMiddleY !== null && activeMiddleY !== null) {
    return activeMiddleY > overMiddleY ? "after" : "before";
  }

  return deltaY > 0 ? "after" : "before";
}

type SortableTodoItemProps = {
  todo: TodoTreeNode;
  level: number;
  openDescriptions: { [id: string]: boolean };
  toggleDescription: (id: string) => void;
  toggleTodo: (id: string, completed: boolean) => void;
  handleCreateSubTodo: (todo: Todo) => void;
  handleEdit: (todo: Todo) => void;
  handleDelete: (todo: Todo) => void;
  userId: userId;
  activeTodoId: string | null;
  overTodoId: string | null;
  onCategorySelect: (category: Category) => void;
};

function getNormalizedSortIndex(todo: Todo): number | null {
  if (typeof todo.sort_index !== "number" || !Number.isFinite(todo.sort_index)) {
    return null;
  }
  return todo.sort_index;
}

function normalizeTodoId(id: string | number | null | undefined): string {
  return id == null ? "" : String(id);
}

function normalizeNullableId(id: string | number | null | undefined): string | null {
  const normalized = normalizeTodoId(id);
  return normalized.length > 0 ? normalized : null;
}

export function getTodoCategoryTitle(todo: Todo, categories: Category[]): string | null {
  const categoryId = normalizeNullableId(todo.category_id);
  if (!categoryId) return null;

  const category = categories.find((item) => normalizeTodoId(item.id) === categoryId);
  return category?.title ?? null;
}

function resolveSameScopeTargetId(
  todoById: Map<string, Todo>,
  movedId: string,
  rawTargetId: string | null
): string | null {
  const normalizedMovedId = normalizeTodoId(movedId);
  const normalizedTargetId = normalizeTodoId(rawTargetId);

  if (!normalizedMovedId || !normalizedTargetId || normalizedMovedId === normalizedTargetId) {
    return null;
  }
  
  const movedTodo = todoById.get(normalizedMovedId);
  const targetTodo = todoById.get(normalizedTargetId);
  if (!movedTodo || !targetTodo) {
    return null;
  }

  const movedParentId = normalizeNullableId(movedTodo.parent_todo);
  let candidate: Todo | undefined = targetTodo;
  const visited = new Set<string>();

  while (candidate && normalizeNullableId(candidate.parent_todo) !== movedParentId) {
    const parentId = normalizeNullableId(candidate.parent_todo);
    if (!parentId || visited.has(parentId)) {
      return null;
    }
    visited.add(parentId);
    candidate = todoById.get(parentId);
  }

  if (!candidate || normalizeNullableId(candidate.parent_todo) !== movedParentId) {
    return null;
  }

  const resolvedId = normalizeTodoId(candidate.id);
  return resolvedId && resolvedId !== normalizedMovedId ? resolvedId : null;
}

export function insertTodoAtTop(prev: Todo[], newTodo: Todo): Todo[] {
  const maxSortIndex = prev.reduce((currentMax, todo) => {
    const sortIndex = todo.sort_index;

    if (typeof sortIndex !== "number" || !Number.isFinite(sortIndex) || sortIndex < 0) {
      return currentMax;
    }

    return Math.max(currentMax, sortIndex);
  }, 0);

  return [
    {
      ...newTodo,
      sort_index: maxSortIndex + 1000,
    },
    ...prev,
  ];
}

export function compareTodoOrder(a: Todo, b: Todo): number {
  const completedDiff = Number(a.completed) - Number(b.completed);
  if (completedDiff !== 0) return completedDiff;

  const aSortIndex = getNormalizedSortIndex(a);
  const bSortIndex = getNormalizedSortIndex(b);

  if (aSortIndex === null && bSortIndex !== null) return 1;
  if (aSortIndex !== null && bSortIndex === null) return -1;

  if (aSortIndex !== null && bSortIndex !== null) {
    const sortDiff = bSortIndex - aSortIndex;
    if (sortDiff !== 0) return sortDiff;
  }

  const aNum = Number(a.id);
  const bNum = Number(b.id);
  if (Number.isNaN(aNum) || Number.isNaN(bNum)) {
    return a.id.localeCompare(b.id);
  }
  return bNum - aNum;

}

// Build tree structure from flat todo array
function buildTodoTree(todos: Todo[]): TodoTreeNode[] {
  const todoMap: { [id: string]: TodoTreeNode } = {};
  const roots: TodoTreeNode[] = [];
  todos.forEach((todo) => {
    todoMap[todo.id] = { ...todo, children: [] };
  });
  todos.forEach((todo) => {
    if (todo.parent_todo) {
      if (todoMap[todo.parent_todo]) {
        todoMap[todo.parent_todo].children.push(todoMap[todo.id]);
      } else {
        // If a limited payload excludes the parent, keep the child visible as a root node.
        roots.push(todoMap[todo.id]);
      }
    } else {
      roots.push(todoMap[todo.id]);
    }
  });
  // Sort each level
  function sortTree(nodes: TodoTreeNode[]) {
    nodes.sort(compareTodoOrder);
    nodes.forEach((n) => n.children && sortTree(n.children));
  }
  sortTree(roots);
  return roots;
}

// Helper to flatten tree into array
function flattenTodoTree(tree: TodoTreeNode[]): Todo[] {
  const result: Todo[] = [];
  function traverse(nodes: TodoTreeNode[]) {
    nodes.forEach((node) => {
      const { children, ...todoData } = node;
      result.push(todoData as Todo);
      if (children && children.length > 0) {
        traverse(children);
      }
    });
  }
  traverse(tree);
  return result;
}

function computeSiblingReorder(
  todos: Todo[],
  movedId: string,
  targetId: string,
  dropPosition: DropPosition,
  tree: TodoTreeNode[],
  categoryId?: string | null
): ReorderComputation | null {
  if (movedId === targetId) return null;

  // Flatten tree to get all todos (not just the flat array which may be incomplete)
  const allTodosFromTree = flattenTodoTree(tree);
  const movedTodo = allTodosFromTree.find((todo) => normalizeTodoId(todo.id) === movedId);
  const targetTodo = allTodosFromTree.find((todo) => normalizeTodoId(todo.id) === targetId);

  if (!movedTodo || !targetTodo) {
    console.error("Todos not found", {
      movedId,
      targetId,
      movedTodoFound: !!movedTodo,
      targetTodoFound: !!targetTodo,
      treeFlattened: allTodosFromTree.map((t) => t.id).slice(0, 20),
    });
    return null;
  }

  const movedParent = normalizeTodoId(movedTodo.parent_todo) || null;
  const targetParent = normalizeTodoId(targetTodo.parent_todo) || null;
  const currentMovedTodo = movedTodo;
  if (movedParent !== targetParent) return null;
  if (Boolean(movedTodo.completed) !== Boolean(targetTodo.completed)) return null;

  const siblings = allTodosFromTree
    .filter((todo) => {
      if ((normalizeTodoId(todo.parent_todo) || null) !== movedParent) return false;
      if (typeof categoryId !== "undefined") {
        if (normalizeNullableId(todo.category_id) !== normalizeNullableId(categoryId)) return false;
      }
      return Boolean(todo.completed) === Boolean(movedTodo.completed);
    })
    .sort(compareTodoOrder);

  const fromIndex = siblings.findIndex((todo) => normalizeTodoId(todo.id) === movedId);
  const targetIndex = siblings.findIndex((todo) => normalizeTodoId(todo.id) === targetId);
  if (fromIndex < 0 || targetIndex < 0) return null;

  let insertionIndex = targetIndex + (dropPosition === "after" ? 1 : 0);
  if (fromIndex < insertionIndex) {
    insertionIndex -= 1;
  }
  if (fromIndex === insertionIndex) return null;

  const reorderedSiblings = arrayMove(siblings, fromIndex, insertionIndex);

  const globalOrder = [...allTodosFromTree].sort(compareTodoOrder);
  const movedSiblingIndex = reorderedSiblings.findIndex((todo) => normalizeTodoId(todo.id) === movedId);
  if (movedSiblingIndex < 0) return null;

  const aboveSibling = movedSiblingIndex > 0 ? reorderedSiblings[movedSiblingIndex - 1] : null;
  const belowSibling =
    movedSiblingIndex < reorderedSiblings.length - 1
      ? reorderedSiblings[movedSiblingIndex + 1]
      : null;

  function getReindexedGlobalOrder(items: Todo[]): Todo[] {
    const total = items.length;
    return items.map((todo, index) => ({
      ...todo,
      sort_index: (total - index) * 1000,
    }));
  }

  function getSortIndexForMove(
    sortIndexById: Map<string, number | null>,
    above: Todo | null,
    below: Todo | null
  ): number {
    const aboveSortIndex = above ? sortIndexById.get(normalizeTodoId(above.id)) : undefined;
    const belowSortIndex = below ? sortIndexById.get(normalizeTodoId(below.id)) : undefined;

    if (!above && typeof belowSortIndex === "number") {
      return belowSortIndex + 1000;
    }

    if (typeof aboveSortIndex === "number" && !below) {
      return Math.max(aboveSortIndex - 1000, 0);
    }

    if (typeof aboveSortIndex === "number" && typeof belowSortIndex === "number") {
      return Math.round((aboveSortIndex + belowSortIndex) / 2);
    }

    const currentSortIndex = getNormalizedSortIndex(currentMovedTodo);
    return currentSortIndex === null ? 0 : Math.max(currentSortIndex, 0);
  }

  const sortIndexById = new Map<string, number | null>(
    globalOrder.map((todo) => [normalizeTodoId(todo.id), getNormalizedSortIndex(todo)])
  );

  let nextSortIndex = getSortIndexForMove(sortIndexById, aboveSibling, belowSibling);
  const aboveNeighborSortIndex = aboveSibling
    ? sortIndexById.get(normalizeTodoId(aboveSibling.id))
    : undefined;
  const belowNeighborSortIndex = belowSibling
    ? sortIndexById.get(normalizeTodoId(belowSibling.id))
    : undefined;
  const midpointCollision =
    (typeof aboveNeighborSortIndex === "number" && nextSortIndex === aboveNeighborSortIndex) ||
    (typeof belowNeighborSortIndex === "number" && nextSortIndex === belowNeighborSortIndex);

  let reindexedMap = sortIndexById;
  if (midpointCollision) {
    reindexedMap = new Map(
      getReindexedGlobalOrder(globalOrder).map((todo) => [
        normalizeTodoId(todo.id),
        getNormalizedSortIndex(todo),
      ])
    );
    nextSortIndex = getSortIndexForMove(reindexedMap, aboveSibling, belowSibling);
  }

  const updatedSortIndexById = new Map<string, number>([[movedId, nextSortIndex]]);

  if (midpointCollision) {
    todos.forEach((todo) => {
      const todoId = normalizeTodoId(todo.id);
      if (!todoId || todoId === movedId) {
        return;
      }

      const reindexedSort = reindexedMap.get(todoId);
      if (typeof reindexedSort !== "number" || !Number.isFinite(reindexedSort)) {
        return;
      }

      const currentSortIndex = getNormalizedSortIndex(todo);
      if (currentSortIndex !== reindexedSort) {
        updatedSortIndexById.set(todoId, reindexedSort);
      }
    });
  }

  const updates = Array.from(updatedSortIndexById, ([id, sort_index]) => ({ id, sort_index }));

  const nextTodos = todos.map((todo) => {
    const todoId = normalizeTodoId(todo.id);
    const updatedSortIndex = updatedSortIndexById.get(todoId);

    if (typeof updatedSortIndex === "number" && Number.isFinite(updatedSortIndex)) {
      return { ...todo, sort_index: updatedSortIndex };
    }

    return todo;
  });

  const scope = {
    parent_todo: movedParent,
    completed: Boolean(movedTodo.completed),
    ...(typeof categoryId !== "undefined" ? { category_id: categoryId } : {}),
  };

  return { nextTodos, updates, scope };
}

function renderSortableTodoGroup(
  tree: TodoTreeNode[],
  level: number,
  sharedProps: Omit<SortableTodoItemProps, "todo" | "level">
) {
  if (tree.length === 0) return null;

  const incomplete = tree.filter((todo) => !todo.completed);
  const completed = tree.filter((todo) => todo.completed);
  const groups = [incomplete, completed].filter((group) => group.length > 0);

  return groups.map((group) => {
    const itemIds = group.map((todo) => todo.id);
    return (
      <SortableContext
        key={`${level}-${group[0].completed ? "completed" : "active"}-${group[0].parent_todo ?? "root"}`}
        items={itemIds}
        strategy={verticalListSortingStrategy}
      >
        {group.map((todo) => (
          <SortableTodoItem
            key={todo.id}
            todo={todo}
            level={level}
            {...sharedProps}
          />
        ))}
      </SortableContext>
    );
  });
}

function SortableTodoItem({
  todo,
  level,
  openDescriptions,
  toggleDescription,
  toggleTodo,
  handleCreateSubTodo,
  handleEdit,
  handleDelete,
  userId,
  activeTodoId,
  overTodoId,
  onCategorySelect,
}: SortableTodoItemProps) {
  const categories = useCategoriesData();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: todo.id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const todoId = normalizeTodoId(todo.id);
  const isDropTarget = overTodoId === todoId && activeTodoId !== todoId;
  const categoryId = normalizeNullableId(todo.category_id);
  const category = categories.find((item) => normalizeTodoId(item.id) === categoryId);

  return (
    <li
      ref={setNodeRef}
      style={style}
      data-testid={`${TODO_LIST_IDS.TODO_ITEM.testId}-${todoId}`}
      className={`relative flex flex-col gap-2 p-4 bg-white rounded-xl shadow hover:shadow-md transition ${getIndentClass(
        level
      )} ${isDragging ? "opacity-60 ring-2 ring-blue-300 z-20" : ""} ${
        isDropTarget ? "bg-blue-50 ring-2 ring-blue-400" : ""
      }`}
    >
      {isDropTarget && (
        <div className="absolute left-2 right-2 top-0 h-1 bg-blue-600 rounded-full z-20" />
      )}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="cursor-grab active:cursor-grabbing text-gray-500 hover:text-gray-700 text-sm"
            aria-label={`${TODO_LIST_TEXT.DRAG_TODO.label} ${todo.title}`}
            title={TODO_LIST_TEXT.DRAG_TODO.label}
            data-testid={`${TODO_LIST_IDS.DRAG_TODO.testId}-${todoId}`}
            {...attributes}
            {...listeners}
          >
            ::
          </button>
          <span 
            className={todo.completed ? "line-through text-gray-400" : ""}
            data-testid={todo.completed ? 
              `${TODO_LIST_IDS.COMPLETED_TODO.completed}-${todoId}` : 
              `${TODO_LIST_IDS.COMPLETED_TODO.uncompleted}-${todoId}`
            }
          >
            {todo.title}
          </span>
          {category && (
            <button
              type="button"
              onClick={() => onCategorySelect(category)}
              className="text-blue-600 hover:underline text-sm"
              data-testid={`${TODO_LIST_IDS.CATEGORY.testId}-${todoId}`}
            >
              {category.title}
            </button>
          )}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => toggleDescription(todo.id)}
            className="text-blue-600 hover:underline text-sm cursor-pointer"
            data-testid={`${TODO_LIST_IDS.TOGGLE_DESCRIPTION.testId}-${todoId}`}
          >
            {openDescriptions[todoId] ? TODO_LIST_TEXT.TOGGLE_DESCRIPTION.hide : TODO_LIST_TEXT.TOGGLE_DESCRIPTION.show}
          </button>
        </div>
      </div>
      {openDescriptions[todoId] && (
        <div
          className="mt-2 text-gray-700 text-sm border-l-4 border-blue-200 pl-4"
          data-testid={`${TODO_LIST_IDS.DESCRIPTION.containerTestId}-${todoId}`}
        >
          {todo.description_html ? (
            <div
              className="prose prose-slate max-w-none break-words text-sm"
              data-testid={`${TODO_LIST_IDS.DESCRIPTION.contentTestId}-${todoId}`}
              dangerouslySetInnerHTML={{ __html: todo.description_html }}
            />
          ) : (
            <p
              className="whitespace-pre-wrap"
              data-testid={`${TODO_LIST_IDS.DESCRIPTION.contentTestId}-${todoId}`}
            >
              {todo.description}
            </p>
          )}
          <div className="flex gap-2 mt-2">
            <button
              onClick={() => toggleTodo(todo.id, !todo.completed)}
              className="px-3 py-1 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition"
              data-testid={`${TODO_LIST_IDS.TOGGLE_COMPLETE.testId}-${todoId}`}
            >
              {todo.completed ? TODO_LIST_TEXT.TOGGLE_COMPLETE.incomplete : TODO_LIST_TEXT.TOGGLE_COMPLETE.complete}
            </button>
            <button
              onClick={() => handleCreateSubTodo(todo)}
              className="px-2 py-1 rounded-lg border border-blue-500 bg-blue-50 hover:bg-blue-100 text-blue-700 text-sm"
              data-testid={`${TODO_LIST_IDS.CREATE_SUB_TODO.testId}-${todoId}`}
            >
              {TODO_LIST_TEXT.CREATE_SUB_TODO.label}
            </button>
            <button
              className="text-blue-600 hover:underline text-xs ml-2"
              onClick={() => handleEdit(todo)}
              data-testid={`${TODO_LIST_IDS.EDIT_TODO.testId}-${todoId}`}
            >
              {TODO_LIST_TEXT.EDIT_TODO.label}
            </button>
            {typeof userId === 'undefined' || userId === null ? (
              <span className="text-gray-400 text-xs ml-2">{GLOBAL.LOADING_WITH_DOTS}</span>
            ) : (
              <button
                type="button"
                className="text-red-600 hover:underline text-xs ml-2"
                data-testid={`${TODO_LIST_IDS.DELETE_TODO.testId}-${todoId}`}
                onClick={() => {
                  if (window.confirm(TODO_LIST_TEXT.DELETE_TODO.confirm)) {
                    handleDelete(todo);
                  }
                }}
              >
                {TODO_LIST_TEXT.DELETE_TODO.label}
              </button>
            )}
          </div>
        </div>
      )}
      {todo.children && todo.children.length > 0 && (
        <ul className="space-y-2">
          {renderSortableTodoGroup(todo.children, level + 1, {
            openDescriptions,
            toggleDescription,
            toggleTodo,
            handleCreateSubTodo,
            handleEdit,
            handleDelete,
            userId,
            activeTodoId,
            overTodoId,
            onCategorySelect,
          })}
        </ul>
      )}
    </li>
  );
}

// Map nesting level to Tailwind margin-left classes (32px per level)
function getIndentClass(level: number): string {
  // Tailwind spacing scale: 8 = 2rem = 32px (base 16px)
  const map = [
    'ml-0',
    'ml-8',
    'ml-16',
    'ml-24',
    'ml-32',
    'ml-40',
    'ml-48',
    'ml-56',
    'ml-64',
    'ml-72',
    'ml-80',
  ];
  const idx = Math.max(0, Math.min(level, map.length - 1));
  return map[idx];
}

export default function TodoList(
  { 
    initialTodos, selectedCategory, 
    showCompleted, handleToggleShowCompleted, onCategorySelect
  
  }: TodoListProps) {
  const { data: session } = useSession();
  const userId = session?.user?.id;
  const { runBlockingFetch } = useGlobalBlockingLoader();
  const [activeTodoId, setActiveTodoId] = React.useState<string | null>(null);
  const [overTodoId, setOverTodoId] = React.useState<string | null>(null);
  const { refreshCategories } = useCategoriesActions();

  // Soft delete a todo
  const handleDelete = async (todo: Todo) => {
    if (!userId) {
      alert(TODO_LIST_TEXT.ALERTS.USER_ID_NOT_LOADED);
      return;
    }
    try {
      const response = await runBlockingFetch(
        API_PATHS.TODOS,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: todo.id, deleted_by: userId }),
        },
        { label: GLOBAL.LOADER_LABELS.DELETING_TODO, cancellable: true }
      );
      if (!response.ok) throw new Error(TODO_LIST_TEXT.DELETE_TODO.failed);
      setTodos((prev: Todo[]) => prev.filter((t: Todo) => t.id !== todo.id));
      await refreshCategories();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      alert(TODO_LIST_TEXT.DELETE_TODO.failed);
    }
  };

  const [todos, setTodos] = React.useState(initialTodos);
  const [openDescriptions, setOpenDescriptions] = React.useState<{ [id: string]: boolean }>({});
  const todoById = React.useMemo(
    () => new Map(todos.map((todo) => [normalizeTodoId(todo.id), todo])),
    [todos]
  );

  React.useEffect(() => {
    setTodos(initialTodos);
  }, [initialTodos]);

  const [showAddForm, setShowAddForm] = React.useState(false);
  const [editTodo, setEditTodo] = React.useState<Todo | null>(null);
  const [parentTodo, setParentTodo] = React.useState<Todo | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    })
  );

  // Fetch todos from Supabase with filter
  const fetchTodos = async (showCompleted: boolean) => {
    try {
      const params = new URLSearchParams({ showCompleted: String(showCompleted) });
      if (typeof selectedCategory === "object" && selectedCategory?.id) {
        params.set("category_id", selectedCategory.id);
      } else if (typeof selectedCategory === "string") {
        params.set("category_id", selectedCategory);
      }
      const response = await runBlockingFetch(
        `${API_PATHS.TODOS}?${params.toString()}`,
        undefined,
        { label: GLOBAL.LOADER_LABELS.LOADING_TODOS, cancellable: true }
      );
      if (!response.ok) throw new Error('Failed to fetch todos');
      const data = await response.json();
      setTodos(Array.isArray(data) ? data : data.todos ?? []);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      // error intentionally ignored
    }
  };

  const handleTodoAdded = (newTodo: Todo) => {
    setTodos((prev: Todo[]) => insertTodoAtTop(prev, newTodo));
    refreshCategories();
    setEditTodo(null);
    setParentTodo(null);
    setShowAddForm(false);
  };

  const handleCreateSubTodo = (todo: Todo) => {
    setParentTodo(todo);
    setShowAddForm(true);
    setEditTodo(null);
  };

  const handleEdit = (todo: Todo) => {
    setEditTodo(todo);
    setShowAddForm(true);
  };

  const toggleTodo = async (id: string, completed: boolean) => {
    try {
      const response = await runBlockingFetch(
        API_PATHS.TODOS,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ id, completed }),
        },
        { label: GLOBAL.LOADER_LABELS.UPDATING_TODO, cancellable: true }
      );

      if (!response.ok) {
        throw new Error(`Failed to update todo: ${response.status} ${response.statusText}`);
      }

      const updatedTodo = await response.json();
      setTodos((prev: Todo[]) => {
        return prev.map((t: Todo) => (t.id === id ? updatedTodo : t));
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      console.error("Failed to update todo via API route:", error);
    }
  };

  const toggleDescription = (id: string) => {
    setOpenDescriptions((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const handleReorder = async (movedId: string, targetId: string, dropPosition: DropPosition) => {
    if (!movedId || !targetId) return;

    const categoryScope = typeof selectedCategory === "object" ? selectedCategory?.id : selectedCategory;
    // Rebuild tree from current todos to avoid stale closure issues
    const currentTree = buildTodoTree([...todos]);
    const result = computeSiblingReorder(todos, movedId, targetId, dropPosition, currentTree, categoryScope);

    if (!result) {
      return;
    }

    const previousTodos = todos;
    setTodos(result.nextTodos);

    try {
      const response = await runBlockingFetch(
        API_PATHS.TODOS,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            reorder: true,
            updates: result.updates,
            parent_todo: result.scope.parent_todo,
            completed: result.scope.completed,
            ...(typeof result.scope.category_id !== "undefined" ? { category_id: result.scope.category_id } : {}),
          }),
        },
        { label: GLOBAL.LOADER_LABELS.SAVING_TODO_ORDER, cancellable: true }
      );

      if (!response.ok) {
        let details = "";
        try {
          const body = await response.json();
          details = body?.error ? `: ${body.error}` : "";
        } catch {
          // ignore parse failure
        }
        throw new Error(`Failed to persist todo order (${response.status})${details}`);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setTodos(previousTodos);
        return;
      }
      console.error("Failed to persist reorder", error);
      setTodos(previousTodos);
      alert(TODO_LIST_TEXT.ALERTS.SAVE_ORDER_FAILED);
    }
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveTodoId(String(event.active.id));
  };

  const handleDragOver = (event: DragOverEvent) => {
    const rawOverId = event.over ? String(event.over.id) : null;
    if (!rawOverId || !activeTodoId) {
      setOverTodoId(null); // Clear highlight and state
      return;
    }
    if (rawOverId === activeTodoId) {
      setOverTodoId(null);
      return;
    }

    const nextOverId = resolveSameScopeTargetId(todoById, activeTodoId, rawOverId);
    if (!nextOverId) return;

    setOverTodoId(nextOverId);
  };

  const handleDragCancel = () => {
    setActiveTodoId(null);
    setOverTodoId(null);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const movedId = String(event.active.id);
    const rawTargetId = event.over ? String(event.over.id) : "";
    const fallbackTargetId = overTodoId && overTodoId !== movedId ? overTodoId : "";
    const initialTargetId = rawTargetId && rawTargetId !== movedId ? rawTargetId : fallbackTargetId;

    // Resolve targetId to same-scope sibling (handles drop landing on a descendant).
    let targetId = initialTargetId;
    if (targetId) {
      const resolvedTargetId = resolveSameScopeTargetId(todoById, movedId, targetId);
      if (resolvedTargetId) {
        targetId = resolvedTargetId;
      }
    }

    const overMiddleY = event.over
      ? event.over.rect.top + event.over.rect.height / 2
      : null;
    const activeMiddleY = event.active.rect.current.translated
      ? event.active.rect.current.translated.top + event.active.rect.current.translated.height / 2
      : null;
    // Keep before/after intent heuristic consistent for both direct and descendant-resolved targets.
    const dropPosition = resolveDropPosition(overMiddleY, activeMiddleY, event.delta.y);

    setActiveTodoId(null);
    setOverTodoId(null);
    if (!targetId) return;
    await handleReorder(movedId, targetId, dropPosition);
  };

  const todoTree = buildTodoTree([...todos]);
  const activeTodo = activeTodoId ? todoById.get(activeTodoId) ?? null : null;

  return (
    <div className="space-y-4" data-testid={TODO_LIST_IDS.ROOT}>
      {/* Toggle show/hide completed todos, placed above and right */}
      <div className="flex justify-end">
        <button
          onClick={() => handleToggleShowCompleted()}
          data-testid={TODO_LIST_IDS.TOGGLE_SHOW_COMPLETED.testId}
          className="px-4 py-2 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition text-sm"
        >
          {showCompleted ? TODO_LIST_TEXT.TOGGLE_SHOW_COMPLETED.hide : TODO_LIST_TEXT.TOGGLE_SHOW_COMPLETED.show}
        </button>
      </div>

      {/* Show/hide AddTodo form link */}
      <div>
        <button
          onClick={() => setShowAddForm((prev) => !prev)}
          className="text-blue-600 hover:underline text-sm mb-2"
          data-testid={TODO_LIST_IDS.TOGGLE_ADD_TODO_FORM.testId}
        >
          {showAddForm ? TODO_LIST_TEXT.TOGGLE_ADD_TODO_FORM.hide : TODO_LIST_TEXT.TOGGLE_ADD_TODO_FORM.show}
        </button>
      </div>

      {/* AddTodo form (conditionally rendered) */}
      {showAddForm && (
        <AddTodo
          onTodoAdded={handleTodoAdded}
          editTodo={editTodo}
          parentTodo={parentTodo}
          userId={userId}
          categoryId={typeof selectedCategory === "object" ? selectedCategory?.id : selectedCategory}
          onTodoUpdated={async () => {
            await fetchTodos(showCompleted);
            setEditTodo(null);
            setParentTodo(null);
            setShowAddForm(false);
          }}
        />
      )}

      {/* Nested Todo list with indented sub-todos */}
      {/* TODO: collisionDetection={closestCenter} was removed to fix bug where drop area wasn't marked
          when dropping on a todo with 3+ children. Can be removed if no issues arise. */}
      <DndContext
        sensors={sensors}
        collisionDetection={rectIntersection}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
      >
        <ul className="space-y-2" data-testid={TODO_LIST_IDS.LIST}>
          {renderSortableTodoGroup(todoTree, 0, {
            openDescriptions,
            toggleDescription,
            toggleTodo,
            handleCreateSubTodo,
            handleEdit,
            handleDelete,
            userId,
            activeTodoId,
            overTodoId,
            onCategorySelect,
          })}
        </ul>
        <DragOverlay>
          {activeTodo ? (
            <div 
              className="p-3 rounded-lg bg-white shadow-lg ring-2 ring-blue-300 text-sm">
              {activeTodo.title}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
