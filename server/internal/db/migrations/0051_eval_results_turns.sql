-- The question as it was asked, kept with each evaluation result: editing a
-- question later does not change how old results read.
ALTER TABLE eval_results ADD COLUMN turns TEXT NOT NULL DEFAULT '';
