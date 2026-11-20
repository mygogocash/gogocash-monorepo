# Call one callback alone and assert which service moved

- Lesson: A unit test that invokes two callbacks together and checks each service was called once cannot detect swapped callbacks; call each callback alone and assert which service moved.
- Why: On #6817, mutant SV12 (crossing settle notice and analytics hooks) survived the CI column and died only on MongoDB recording 07.
- Source: #6817 (6817-dd462ee-firstpass)
