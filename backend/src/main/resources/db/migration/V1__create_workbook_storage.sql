CREATE TABLE workbook_functions (singleton_key INTEGER PRIMARY KEY CHECK (singleton_key = 1), definitions TEXT NOT NULL);
INSERT INTO workbook_functions (singleton_key, definitions) VALUES (1, '[]');
CREATE TABLE function_revisions (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL CHECK (revision >= 0)
);

CREATE TABLE workbook_metadata (
    singleton_key INTEGER PRIMARY KEY CHECK (singleton_key = 1),
    schema_version INTEGER NOT NULL,
    manifest_revision INTEGER NOT NULL DEFAULT 0 CHECK (manifest_revision >= 0)
);

INSERT INTO workbook_metadata (singleton_key, schema_version, manifest_revision)
VALUES (1, 1, 0);

CREATE TABLE sheet_documents (
    id BLOB PRIMARY KEY CHECK (typeof(id) = 'blob' AND length(id) = 16),
    name TEXT NOT NULL UNIQUE,
    content_kind TEXT NOT NULL CHECK (content_kind = 'TABULAR'),
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
    model_id BLOB REFERENCES data_models(id),
    model_formula_bindings TEXT,
    column_names TEXT NOT NULL DEFAULT '{}',
    sorting TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE data_models (
    id BLOB PRIMARY KEY CHECK (typeof(id) = 'blob' AND length(id) = 16),
    name TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
CREATE TABLE data_model_columns (
    model_id BLOB NOT NULL REFERENCES data_models(id) ON DELETE CASCADE,
    id BLOB NOT NULL CHECK (typeof(id) = 'blob' AND length(id) = 16),
    name TEXT NOT NULL,
    column_kind TEXT NOT NULL CHECK (column_kind IN ('MANUAL', 'CALCULATED')),
    column_type TEXT NOT NULL CHECK (column_type IN ('STRING', 'INT', 'FLOAT', 'BOOLEAN', 'DATE', 'DATETIME')),
    formula TEXT,
    column_order INTEGER NOT NULL CHECK (column_order >= 0),
    PRIMARY KEY (model_id, id), UNIQUE (model_id, name), UNIQUE (model_id, column_order),
    CHECK ((column_kind = 'MANUAL' AND formula IS NULL) OR (column_kind = 'CALCULATED' AND formula IS NOT NULL AND trim(formula) <> ''))
);

CREATE TABLE workbook_sheets (
    sheet_id BLOB PRIMARY KEY,
    sheet_order INTEGER NOT NULL UNIQUE CHECK (sheet_order >= 0),
    FOREIGN KEY (sheet_id) REFERENCES sheet_documents(id) ON DELETE CASCADE
);

CREATE TABLE frame_state (
    sheet_id BLOB PRIMARY KEY,
    position_x REAL NOT NULL,
    position_y REAL NOT NULL,
    frame_width REAL NOT NULL CHECK (frame_width > 0),
    frame_height REAL NOT NULL CHECK (frame_height > 0),
    z_index INTEGER NOT NULL CHECK (z_index >= 1),
    visual_scale REAL NOT NULL DEFAULT 1.0 CHECK (visual_scale >= 0.1 AND visual_scale <= 8.0),
    FOREIGN KEY (sheet_id) REFERENCES sheet_documents(id) ON DELETE CASCADE
);

CREATE TABLE sheet_rows (
    sheet_id BLOB NOT NULL,
    row_id BLOB NOT NULL CHECK (typeof(row_id) = 'blob' AND length(row_id) = 16),
    row_order INTEGER NOT NULL CHECK (row_order >= 0),
    PRIMARY KEY (sheet_id, row_id),
    UNIQUE (sheet_id, row_order),
    FOREIGN KEY (sheet_id) REFERENCES sheet_documents(id) ON DELETE CASCADE
);

CREATE TABLE sheet_columns (
    sheet_id BLOB NOT NULL,
    column_id BLOB NOT NULL CHECK (typeof(column_id) = 'blob' AND length(column_id) = 16),
    column_order INTEGER NOT NULL CHECK (column_order >= 0),
    PRIMARY KEY (sheet_id, column_id),
    UNIQUE (sheet_id, column_order),
    FOREIGN KEY (sheet_id) REFERENCES sheet_documents(id) ON DELETE CASCADE
);

CREATE TABLE sheet_model_column_bindings (
    sheet_id BLOB NOT NULL,
    property_id BLOB NOT NULL CHECK (typeof(property_id) = 'blob' AND length(property_id) = 16),
    column_id BLOB NOT NULL CHECK (typeof(column_id) = 'blob' AND length(column_id) = 16),
    PRIMARY KEY (sheet_id, property_id),
    UNIQUE (sheet_id, column_id),
    FOREIGN KEY (sheet_id) REFERENCES sheet_documents(id) ON DELETE CASCADE,
    FOREIGN KEY (sheet_id, column_id) REFERENCES sheet_columns(sheet_id, column_id) ON DELETE CASCADE
);

CREATE TABLE cells (
    sheet_id BLOB NOT NULL,
    row_id BLOB NOT NULL,
    column_id BLOB NOT NULL,
    raw_content TEXT NOT NULL CHECK (raw_content <> ''),
    PRIMARY KEY (sheet_id, row_id, column_id),
    FOREIGN KEY (sheet_id, row_id) REFERENCES sheet_rows(sheet_id, row_id) ON DELETE CASCADE,
    FOREIGN KEY (sheet_id, column_id) REFERENCES sheet_columns(sheet_id, column_id) ON DELETE CASCADE
);

CREATE TABLE row_presentation (
    sheet_id BLOB NOT NULL,
    row_id BLOB NOT NULL,
    height REAL NOT NULL CHECK (height >= 16 AND height <= 1000),
    PRIMARY KEY (sheet_id, row_id),
    FOREIGN KEY (sheet_id, row_id) REFERENCES sheet_rows(sheet_id, row_id) ON DELETE CASCADE
);

CREATE TABLE column_presentation (
    sheet_id BLOB NOT NULL,
    column_id BLOB NOT NULL,
    width REAL NOT NULL CHECK (width >= 24 AND width <= 2000),
    PRIMARY KEY (sheet_id, column_id),
    FOREIGN KEY (sheet_id, column_id) REFERENCES sheet_columns(sheet_id, column_id) ON DELETE CASCADE
);

CREATE TABLE row_format_presentation (
    sheet_id BLOB NOT NULL,
    row_id BLOB NOT NULL,
    format_kind TEXT CHECK (format_kind IN ('general', 'number', 'percent')),
    precision INTEGER CHECK (precision IS NULL OR (precision >= 0 AND precision <= 10)),
    font_weight TEXT CHECK (font_weight IS NULL OR font_weight IN ('normal', 'bold')),
    horizontal_alignment TEXT CHECK (horizontal_alignment IS NULL OR horizontal_alignment IN ('general', 'left', 'center', 'right')),
    text_color TEXT,
    fill_color TEXT,
    PRIMARY KEY (sheet_id, row_id),
    FOREIGN KEY (sheet_id, row_id) REFERENCES sheet_rows(sheet_id, row_id) ON DELETE CASCADE
);
CREATE TABLE column_format_presentation (
    sheet_id BLOB NOT NULL,
    column_id BLOB NOT NULL,
    format_kind TEXT CHECK (format_kind IN ('general', 'number', 'percent')),
    precision INTEGER CHECK (precision IS NULL OR (precision >= 0 AND precision <= 10)),
    font_weight TEXT CHECK (font_weight IS NULL OR font_weight IN ('normal', 'bold')),
    horizontal_alignment TEXT CHECK (horizontal_alignment IS NULL OR horizontal_alignment IN ('general', 'left', 'center', 'right')),
    text_color TEXT,
    fill_color TEXT,
    PRIMARY KEY (sheet_id, column_id),
    FOREIGN KEY (sheet_id, column_id) REFERENCES sheet_columns(sheet_id, column_id) ON DELETE CASCADE
);
CREATE TABLE cell_format_presentation (
    sheet_id BLOB NOT NULL,
    cell_key TEXT NOT NULL,
    format_kind TEXT CHECK (format_kind IN ('general', 'number', 'percent')),
    precision INTEGER CHECK (precision IS NULL OR (precision >= 0 AND precision <= 10)),
    font_weight TEXT CHECK (font_weight IS NULL OR font_weight IN ('normal', 'bold')),
    horizontal_alignment TEXT CHECK (horizontal_alignment IS NULL OR horizontal_alignment IN ('general', 'left', 'center', 'right')),
    text_color TEXT,
    fill_color TEXT,
    PRIMARY KEY (sheet_id, cell_key),
    FOREIGN KEY (sheet_id) REFERENCES sheet_documents(id) ON DELETE CASCADE
);
