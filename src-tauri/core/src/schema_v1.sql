CREATE TABLE user_profile(id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE app_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;

CREATE TABLE currencies(code TEXT PRIMARY KEY CHECK(length(code) BETWEEN 2 AND 8), name TEXT NOT NULL, symbol TEXT NOT NULL DEFAULT '',
  decimals INTEGER NOT NULL CHECK(decimals BETWEEN 0 AND 4), active INTEGER NOT NULL DEFAULT 1);
-- rate_e12: price of ONE unit of `currency` in the book currency, times 10^12.
CREATE TABLE exchange_rates(id INTEGER PRIMARY KEY, currency TEXT NOT NULL REFERENCES currencies(code), date TEXT NOT NULL,
  rate_e12 INTEGER NOT NULL CHECK(rate_e12>0), source TEXT NOT NULL DEFAULT 'manual', created_at TEXT NOT NULL, UNIQUE(currency,date));

CREATE TABLE accounts(id INTEGER PRIMARY KEY, name TEXT NOT NULL CHECK(name<>''),
  type TEXT NOT NULL CHECK(type IN('bank','cash','wallet','savings','card','other')),
  currency TEXT NOT NULL REFERENCES currencies(code), institution TEXT, number TEXT, notes TEXT, archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE categories(id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN('income','expense')), name TEXT NOT NULL CHECK(name<>''),
  system_key TEXT UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);

-- Chart of accounts. Every account, category, debt, savings goal and asset owns one ledger account.
CREATE TABLE ledger_accounts(id INTEGER PRIMARY KEY, class TEXT NOT NULL CHECK(class IN('asset','liability','income','expense','equity')),
  owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL, UNIQUE(owner_type,owner_id));

CREATE TABLE transactions(id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN
  ('opening','income','expense','transfer','savings','debt','debt_payment','asset_purchase','asset_sale','valuation')),
  date TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', payee TEXT, notes TEXT,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0), currency TEXT NOT NULL REFERENCES currencies(code),
  ref_type TEXT, ref_id INTEGER, posted INTEGER NOT NULL DEFAULT 0, voided_at TEXT, replaced_by INTEGER REFERENCES transactions(id),
  created_at TEXT NOT NULL);
CREATE INDEX ix_tx_date ON transactions(date);
CREATE INDEX ix_tx_ref ON transactions(ref_type,ref_id);
-- Debits positive, credits negative. base_minor is the value in the book currency on the transaction date.
CREATE TABLE transaction_entries(id INTEGER PRIMARY KEY, transaction_id INTEGER NOT NULL REFERENCES transactions(id),
  ledger_id INTEGER NOT NULL REFERENCES ledger_accounts(id), currency TEXT NOT NULL REFERENCES currencies(code),
  amount_minor INTEGER NOT NULL, base_minor INTEGER NOT NULL, rate_e12 INTEGER NOT NULL CHECK(rate_e12>0));
CREATE INDEX ix_en_tx ON transaction_entries(transaction_id);
CREATE INDEX ix_en_ledger ON transaction_entries(ledger_id);

-- The database itself refuses unbalanced or edited postings, whatever the application does.
CREATE TRIGGER tx_insert_unposted BEFORE INSERT ON transactions WHEN NEW.posted<>0 BEGIN SELECT RAISE(ABORT,'LEDGER_LOCKED'); END;
CREATE TRIGGER tx_balance BEFORE UPDATE OF posted ON transactions WHEN NEW.posted=1 AND OLD.posted=0 AND (
  (SELECT COALESCE(SUM(base_minor),1) FROM transaction_entries WHERE transaction_id=NEW.id)<>0 OR
  (SELECT COUNT(*) FROM transaction_entries WHERE transaction_id=NEW.id)<2) BEGIN SELECT RAISE(ABORT,'LEDGER_UNBALANCED'); END;
CREATE TRIGGER tx_frozen BEFORE UPDATE OF kind,date,amount_minor,currency,posted ON transactions WHEN OLD.posted=1 BEGIN SELECT RAISE(ABORT,'LEDGER_LOCKED'); END;
CREATE TRIGGER tx_nodelete BEFORE DELETE ON transactions WHEN OLD.posted=1 BEGIN SELECT RAISE(ABORT,'LEDGER_LOCKED'); END;
CREATE TRIGGER en_noinsert BEFORE INSERT ON transaction_entries WHEN (SELECT posted FROM transactions WHERE id=NEW.transaction_id)=1 BEGIN SELECT RAISE(ABORT,'LEDGER_LOCKED'); END;
CREATE TRIGGER en_noupdate BEFORE UPDATE ON transaction_entries BEGIN SELECT RAISE(ABORT,'LEDGER_LOCKED'); END;
CREATE TRIGGER en_nodelete BEFORE DELETE ON transaction_entries WHEN (SELECT posted FROM transactions WHERE id=OLD.transaction_id)=1 BEGIN SELECT RAISE(ABORT,'LEDGER_LOCKED'); END;

CREATE VIEW v_entries AS SELECT e.id, e.transaction_id, e.currency, e.amount_minor, e.base_minor, l.class, l.owner_type, l.owner_id,
  t.date, t.kind FROM transaction_entries e JOIN transactions t ON t.id=e.transaction_id JOIN ledger_accounts l ON l.id=e.ledger_id
  WHERE t.posted=1 AND t.voided_at IS NULL;

CREATE TABLE transfers(id INTEGER PRIMARY KEY, transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
  from_account_id INTEGER NOT NULL REFERENCES accounts(id), to_account_id INTEGER NOT NULL REFERENCES accounts(id),
  from_minor INTEGER NOT NULL, to_minor INTEGER NOT NULL, fee_minor INTEGER NOT NULL DEFAULT 0, CHECK(from_account_id<>to_account_id));

CREATE TABLE budgets(id INTEGER PRIMARY KEY, category_id INTEGER NOT NULL REFERENCES categories(id), period TEXT NOT NULL CHECK(period IN('monthly','annual')),
  currency TEXT NOT NULL REFERENCES currencies(code), amount_minor INTEGER NOT NULL CHECK(amount_minor>0), notes TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE UNIQUE INDEX ux_budget ON budgets(category_id,period) WHERE deleted_at IS NULL;

CREATE TABLE debts(id INTEGER PRIMARY KEY, direction TEXT NOT NULL CHECK(direction IN('owe','lent')), counterparty TEXT NOT NULL CHECK(counterparty<>''),
  currency TEXT NOT NULL REFERENCES currencies(code), principal_minor INTEGER NOT NULL CHECK(principal_minor>0), date TEXT NOT NULL, due_date TEXT,
  notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE debt_installments(id INTEGER PRIMARY KEY, debt_id INTEGER NOT NULL REFERENCES debts(id), seq INTEGER NOT NULL, due_date TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>0), UNIQUE(debt_id,seq));
CREATE TABLE debt_payments(id INTEGER PRIMARY KEY, debt_id INTEGER NOT NULL REFERENCES debts(id), transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
  account_id INTEGER NOT NULL REFERENCES accounts(id), principal_minor INTEGER NOT NULL, interest_minor INTEGER NOT NULL DEFAULT 0);

CREATE TABLE savings_goals(id INTEGER PRIMARY KEY, name TEXT NOT NULL CHECK(name<>''), currency TEXT NOT NULL REFERENCES currencies(code),
  target_minor INTEGER NOT NULL CHECK(target_minor>0), target_date TEXT, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE savings_movements(id INTEGER PRIMARY KEY, goal_id INTEGER NOT NULL REFERENCES savings_goals(id), transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
  account_id INTEGER NOT NULL REFERENCES accounts(id), amount_minor INTEGER NOT NULL);

CREATE TABLE assets(id INTEGER PRIMARY KEY, name TEXT NOT NULL CHECK(name<>''), type TEXT NOT NULL DEFAULT 'other', currency TEXT NOT NULL REFERENCES currencies(code),
  date TEXT NOT NULL, location TEXT, serial TEXT, notes TEXT, sold_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);

CREATE TABLE recurring_items(id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN('income','expense')), name TEXT NOT NULL CHECK(name<>''),
  currency TEXT NOT NULL REFERENCES currencies(code), amount_minor INTEGER NOT NULL CHECK(amount_minor>0), account_id INTEGER NOT NULL REFERENCES accounts(id),
  category_id INTEGER NOT NULL REFERENCES categories(id), freq TEXT NOT NULL CHECK(freq IN('daily','weekly','monthly','yearly')), interval INTEGER NOT NULL DEFAULT 1 CHECK(interval>0),
  start_date TEXT NOT NULL, next_due TEXT NOT NULL, end_date TEXT, auto_post INTEGER NOT NULL DEFAULT 0, notes TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);

CREATE TABLE tasks(id INTEGER PRIMARY KEY, title TEXT NOT NULL CHECK(title<>''), notes TEXT, priority INTEGER NOT NULL DEFAULT 2 CHECK(priority BETWEEN 1 AND 4), category TEXT,
  due_date TEXT, completed_at TEXT, freq TEXT CHECK(freq IS NULL OR freq IN('daily','weekly','monthly','yearly')), anchor TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE INDEX ix_tasks_due ON tasks(due_date);
CREATE TABLE calendar_events(id INTEGER PRIMARY KEY, title TEXT NOT NULL CHECK(title<>''), type TEXT NOT NULL DEFAULT 'event' CHECK(type IN('appointment','meeting','event','reminder','important')),
  date TEXT NOT NULL, end_date TEXT, start_time TEXT, end_time TEXT, location TEXT, notes TEXT, remind_minutes INTEGER,
  freq TEXT CHECK(freq IS NULL OR freq IN('daily','weekly','monthly','yearly')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE INDEX ix_events_date ON calendar_events(date);
CREATE TABLE goals(id INTEGER PRIMARY KEY, title TEXT NOT NULL CHECK(title<>''), area TEXT NOT NULL DEFAULT 'personal' CHECK(area IN('personal','professional')),
  horizon TEXT NOT NULL DEFAULT 'short' CHECK(horizon IN('short','long')), notes TEXT, target_date TEXT, progress INTEGER NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 100),
  achieved_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE goal_milestones(id INTEGER PRIMARY KEY, goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE, title TEXT NOT NULL CHECK(title<>''), due_date TEXT, done_at TEXT);
CREATE TABLE habits(id INTEGER PRIMARY KEY, name TEXT NOT NULL CHECK(name<>''), target_per_week INTEGER NOT NULL DEFAULT 7 CHECK(target_per_week BETWEEN 1 AND 7), notes TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE habit_logs(habit_id INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE, date TEXT NOT NULL, PRIMARY KEY(habit_id,date)) WITHOUT ROWID;
CREATE TABLE notes(id INTEGER PRIMARY KEY, title TEXT NOT NULL CHECK(title<>''), body TEXT NOT NULL DEFAULT '', body_text TEXT NOT NULL DEFAULT '', category TEXT, tags TEXT,
  pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);

CREATE TABLE documents(id INTEGER PRIMARY KEY, title TEXT NOT NULL CHECK(title<>''), type TEXT NOT NULL DEFAULT 'personal' CHECK(type IN('personal','official','contract','certificate','identification','vehicle','insurance','other')),
  number TEXT, issuer TEXT, issue_date TEXT, expiry_date TEXT, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE INDEX ix_docs_expiry ON documents(expiry_date);
CREATE TABLE attachments(id INTEGER PRIMARY KEY, owner_type TEXT NOT NULL CHECK(owner_type IN('transaction','document','asset','debt')), owner_id INTEGER NOT NULL,
  filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, blob TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
CREATE INDEX ix_att_owner ON attachments(owner_type,owner_id);

CREATE TABLE notifications(id INTEGER PRIMARY KEY, dedup_key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, title TEXT NOT NULL, date TEXT, link TEXT, created_at TEXT NOT NULL, read_at TEXT);
CREATE TABLE audit_logs(id INTEGER PRIMARY KEY, at TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INTEGER NOT NULL DEFAULT 0, detail TEXT NOT NULL DEFAULT '');
CREATE TRIGGER audit_noupdate BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT,'AUDIT_LOCKED'); END;
CREATE TRIGGER audit_nodelete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT,'AUDIT_LOCKED'); END;
CREATE TABLE backup_history(id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
  cloud_status TEXT NOT NULL DEFAULT 'none', cloud_attempts INTEGER NOT NULL DEFAULT 0, cloud_next INTEGER NOT NULL DEFAULT 0, cloud_error TEXT);
