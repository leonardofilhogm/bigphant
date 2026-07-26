import { useTheme } from "next-themes"
import CodeMirror from "@uiw/react-codemirror"
import { json } from "@codemirror/lang-json"

interface JsonRowEditorProps {
  value: string
  onChange: (value: string) => void
  readOnly?: boolean
}

const extensions = [json()]

// Row-as-JSON editor for the row panel's JSON mode (row-panel-json-view spec
// M2/M3). Same CodeMirror setup (theme, gutters) as the SQL editor, minus SQL
// autocomplete/keymaps — brace matching and search (⌘F) come from basicSetup.
export function JsonRowEditor({ value, onChange, readOnly = false }: JsonRowEditorProps) {
  const { resolvedTheme } = useTheme()

  return (
    <div className="h-full overflow-auto text-xs [&_.cm-editor]:h-full [&_.cm-editor]:bg-transparent [&_.cm-gutters]:bg-transparent">
      <CodeMirror
        value={value}
        height="100%"
        theme={resolvedTheme === "dark" ? "dark" : "light"}
        extensions={extensions}
        onChange={onChange}
        readOnly={readOnly}
        basicSetup={{ foldGutter: false }}
      />
    </div>
  )
}
