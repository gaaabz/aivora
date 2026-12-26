import type { JSX, ReactNode } from "react"
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"

import {
  createTasksStore,
  LOADING_TASKS,
  readTasksBridge,
  type TasksState,
  type TasksStore,
} from "./tasks-store"

export interface Tasks extends TasksState {
  readonly reload: TasksStore["load"]
  readonly change: TasksStore["change"]
}

const idle = createTasksStore(undefined)

const TasksContext = createContext<Tasks>({
  ...LOADING_TASKS,
  reload: idle.load,
  change: idle.change,
})

export function useTasks(): Tasks {
  return useContext(TasksContext)
}

export interface TasksProviderProps {
  readonly initialState?: TasksState
  readonly children?: ReactNode
}

export function TasksProvider({ initialState, children }: TasksProviderProps): JSX.Element {
  const [store] = useState(() =>
    createTasksStore(readTasksBridge((globalThis as { aivora?: unknown }).aivora), initialState),
  )
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  useEffect(() => {
    void store.load()
  }, [store])
  const value = useMemo<Tasks>(
    () => ({ ...state, reload: store.load, change: store.change }),
    [state, store],
  )
  return <TasksContext.Provider value={value}>{children}</TasksContext.Provider>
}
