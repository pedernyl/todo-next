import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Category, Todo } from "../../types";
import TodoList from "../components/TodoList";

const category: Category = {
  id: "category-1",
  title: "Work",
  owner_id: 1,
  has_active_todos: true,
  completed: false,
};

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: 1 } } }),
}));

vi.mock("../context/CategoriesContext", () => ({
  useCategoriesActions: () => ({ refreshCategories: vi.fn() }),
  useCategoriesData: () => [category],
}));

vi.mock("../context/GlobalBlockingLoaderContext", () => ({
  useGlobalBlockingLoader: () => ({ runBlockingFetch: vi.fn() }),
}));

vi.mock("@dnd-kit/core", async () => {
  const React = await import("react");
  return {
    rectIntersection: vi.fn(),
    DndContext: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    DragOverlay: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    PointerSensor: class PointerSensor {},
    useSensor: vi.fn(),
    useSensors: vi.fn(() => []),
  };
});

vi.mock("@dnd-kit/sortable", async () => {
  const React = await import("react");
  return {
    arrayMove: vi.fn(),
    SortableContext: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    verticalListSortingStrategy: {},
    useSortable: () => ({
      attributes: {},
      listeners: {},
      setNodeRef: vi.fn(),
      transform: null,
      transition: undefined,
      isDragging: false,
    }),
  };
});

vi.mock("@dnd-kit/utilities", () => ({
  CSS: { Transform: { toString: vi.fn(() => undefined) } },
}));

describe("TodoList category label", () => {
  it("selects the todo's category when its label is clicked", () => {
    const onCategorySelect = vi.fn();
    const todo: Todo = {
      id: "todo-1",
      title: "Finish report",
      description: "",
      completed: false,
      owner_id: 1,
      category_id: category.id,
    };
    const subTodo: Todo = {
      ...todo,
      id: "todo-2",
      title: "Review figures",
      parent_todo: todo.id,
    };

    render(
      <TodoList
        initialTodos={[todo, subTodo]}
        selectedCategory={null}
        showCompleted={false}
        handleToggleShowCompleted={vi.fn()}
        onCategorySelect={onCategorySelect}
      />
    );

    fireEvent.click(screen.getByTestId("todoCategory-todo-2"));

    expect(onCategorySelect).toHaveBeenCalledWith(category);
  });
});
