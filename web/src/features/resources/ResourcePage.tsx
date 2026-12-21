import { useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import {
  Button,
  DataPanel,
  EmptyState,
  PageHeading,
  PageStats,
  RowActions,
  SearchField,
  SelectField,
} from "@/components/ui";
import { Dialog } from "@/components/Dialog";
import type { FormContext } from "./resourceTypes";

export type Column<T> = { header: string; cell: (row: T) => ReactNode };
export type RowHelpers<T> = {
  update: (id: string, patch: Partial<T>) => void;
  remove: (id: string) => void;
  notify: (message: string) => void;
};

type Props<T extends { id: string }> = {
  title: string;
  description: string;
  panelTitle: string;
  panelDescription: string;
  noun: string;
  initialRows: T[];
  columns: Column<T>[];
  searchText: (row: T) => string;
  stats: (rows: T[]) => { label: string; value: ReactNode }[];
  filter?: { label: string; allLabel: string; options: string[]; match: (row: T, option: string) => boolean };
  rowActions?: (row: T, helpers: RowHelpers<T>) => ReactNode;
  create?: { label: string; createdMessage: string; form: (context: FormContext<T>) => ReactNode };
  onNotice: (message: string) => void;
};

// One list page for every resource type: stats, search, filter, table, row actions, and a create dialog.
export function ResourcePage<T extends { id: string }>({
  title,
  description,
  panelTitle,
  panelDescription,
  noun,
  initialRows,
  columns,
  searchText,
  stats,
  filter,
  rowActions,
  create,
  onNotice,
}: Props<T>) {
  const [rows, setRows] = useState(initialRows);
  const [query, setQuery] = useState("");
  const [option, setOption] = useState(filter?.allLabel ?? "");
  const [creating, setCreating] = useState(false);

  const visible = rows.filter(
    (row) =>
      searchText(row).toLowerCase().includes(query.trim().toLowerCase()) &&
      (!filter || option === filter.allLabel || filter.match(row, option)),
  );
  const helpers: RowHelpers<T> = {
    update: (id, patch) => setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row))),
    remove: (id) => setRows((current) => current.filter((row) => row.id !== id)),
    notify: onNotice,
  };
  const close = () => setCreating(false);
  const add = (row: T) => {
    setRows((current) => [row, ...current]);
    onNotice(create?.createdMessage ?? "");
  };

  return (
    <>
      <PageHeading
        title={title}
        description={description}
        action={
          create && (
            <Button icon={<Plus size={16} />} onClick={() => setCreating(true)}>
              {create.label}
            </Button>
          )
        }
      />
      <PageStats label={`${title} summary`} items={stats(rows)} />
      <DataPanel
        title={panelTitle}
        description={panelDescription}
        tools={
          <>
            <SearchField
              label={`Search ${noun}s`}
              placeholder={`Search ${noun}s…`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {filter && (
              <SelectField label={filter.label} value={option} onChange={(event) => setOption(event.target.value)}>
                <option>{filter.allLabel}</option>
                {filter.options.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </SelectField>
            )}
          </>
        }
        footer={
          <>
            Showing {visible.length} of {rows.length} {noun}s
          </>
        }
      >
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {columns.map((column) => (
                  <th scope="col" key={column.header}>
                    {column.header}
                  </th>
                ))}
                {rowActions && (
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.id}>
                  {columns.map((column) => (
                    <td key={column.header}>{column.cell(row)}</td>
                  ))}
                  {rowActions && (
                    <td>
                      <RowActions>{rowActions(row, helpers)}</RowActions>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {visible.length === 0 && <EmptyState>No {noun}s match your search.</EmptyState>}
        </div>
      </DataPanel>
      {creating && create && (
        <Dialog title={create.label} size="wide" onClose={close}>
          {create.form({ existing: rows, onCreate: add, onDone: close, onCancel: close })}
        </Dialog>
      )}
    </>
  );
}
