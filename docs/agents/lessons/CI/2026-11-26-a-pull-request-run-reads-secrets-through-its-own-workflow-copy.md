# A pull request run reads secrets through its own copy of a workflow

- Lesson: Name no secret in any workflow a pull request can start, and test for the secrets context in the raw file (`secrets.X`, `secrets['X']`, `toJSON(secrets)`, `secrets: inherit`), not for the text `secrets.`: ci.yml's job named `secrets` and `needs.secrets.result` are not the context, and a `${{ }}` on a shell comment line inside a run script is still evaluated.
- Why: Probes 4 and 5 showed that a same-repo pull request run, running a workflow file it added, receives 13 of the 29 secrets main's workflows name. Only Depot's branch attribute keeps a secret out of such a run, and it can be set only once no job a pull request starts needs one.
- Source: #7077 (secret scoping step 1); probes 4 and 5 in #7070 and #7072
