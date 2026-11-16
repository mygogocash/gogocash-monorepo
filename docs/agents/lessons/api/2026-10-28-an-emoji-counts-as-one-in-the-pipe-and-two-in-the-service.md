# An emoji counts as one in the pipe and two in the service

- Lesson: Do not stack a pipe length check and a service string-length check on the same field; validator.js isLength counts a surrogate pair as one, JavaScript .length counts UTF-16 units, and class-validator runs decorators bottom-up. Unknown keys fail first with "property X should not exist", in key order, and @IsDateString is not a strict ISO check.
- Why: On MissingOrderQueryDto.search the pipe message fired at 121 characters or more, and the service message "The search you provided is not valid." fired for 61 to 120 emoji. A round-2 fix replaced the service check with the pipe check, and a test pinned that 120 emoji pass.
- Source: #4426
