import json
from itertools import permutations
import unittest
from unittest.mock import AsyncMock, patch

import main
from vision_images import cross_check_text_answers, cross_check_visual_answers, solve_matrix_choice, VisionUnconfirmedError


INVERSE = r'For $A=\begin{bmatrix}2&1\\5&3\end{bmatrix}$, what is $A^{-1}$ computed using the adjugate method?'
INVERSE_ANSWER = r'$\begin{bmatrix}3&-1\\-5&2\end{bmatrix}$'
PRODUCT = 'For matrices $A$ with shape $(m, n)$ and $B$ with shape $(p, q)$, which condition must hold for the product $AB$ to be defined?'
PRODUCT_OPTIONS = '\nA. $m = q$\nB. $n = q$\nC. $m = p$\nD. $n = p$'
PIVOTS = 'How many pivots does the following RREF matrix have? '
PIVOT_OPTIONS = '\nA. 1\nB. 2\nC. 3\nD. 0'


class MatrixChoiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_row_parallel_question_uses_inner_dimension_without_a_model(self):
        question = ('In Row Parallelism, why must the input also be split, not just the weights?\n'
                    'Question format: select one answer.\n'
                    'A. So that each GPU receives a smaller batch share.\n'
                    'B. So that the input shape matches the weight rows.\n'
                    'C. So that the output no longer needs combining.\n'
                    'D. So that each GPU can use a different optimizer.')
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            result = await main.solve_questions(main.PageContent(
                text=question, url='https://example.test', practice_type='mcq', verify_answer=True))
            self.assertTrue(result['answer_verified'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], 'Option B: So that the input shape matches the weight rows.')
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_automation_calculates_both_questions_without_a_provider(self):
        inverse_options = '\n'.join((
            '', f'A. {INVERSE_ANSWER}', r'B. $\begin{bmatrix}3&1\\5&2\end{bmatrix}$',
            r'C. $\begin{bmatrix}-3&1\\5&-2\end{bmatrix}$', r'D. $\begin{bmatrix}2&-1\\-5&3\end{bmatrix}$',
        ))
        cases = (
            ('16of 20 questions1 Mark' + INVERSE, inverse_options, f'Option A: {INVERSE_ANSWER}'),
            ('9of 20 questions1 Mark' + PRODUCT, PRODUCT_OPTIONS, 'Option D: $n = p$'),
            (PIVOTS + '[[1,0,2],[0,1,-1],[0,0,0]]', PIVOT_OPTIONS, 'Option B: 2'),
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            for question, options, expected in cases:
                result = await main.solve_questions(main.PageContent(
                    text=question + '\nQuestion format: select one answer.' + options,
                    url='https://example.test', practice_type='mcq', verify_answer=True,
                ))
                self.assertTrue(result['answer_verified'])
                self.assertEqual(json.loads(result['results'])[0]['answer'], expected)
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_vision_uses_complete_dom_math_without_a_vision_provider(self):
        with patch.object(main, '_groq_clients', []), patch.object(main, 'compress_image_base64', return_value='chart'):
            cases = (
                (PRODUCT, PRODUCT_OPTIONS, 'Option D: $n = p$'),
                (PIVOTS + r'$\begin{bmatrix}1&0&2\\0&1&−1\\0&0&0\end{bmatrix}$', PIVOT_OPTIONS, 'Option B: 2'),
            )
            for question, options, expected in cases:
                result = await main.solve_vision(main.VisionContent(
                    image='chart', text=question + '\nSelect one answer.' + options,
                    url='https://example.test', practice_type='mcq', verify_answer=True,
                ))
                self.assertTrue(result['answer_verified'])
                self.assertEqual(json.loads(result['results'])[0]['answer'], expected)

    def test_rref_pivot_count_for_rectangular_and_zero_matrices(self):
        self.assertEqual(solve_matrix_choice(PIVOTS + '[[0,1,3,0],[0,0,0,1]]' + PIVOT_OPTIONS)['answer'], 'Option B: 2')
        self.assertEqual(solve_matrix_choice(PIVOTS + '[[0,0],[0,0]]' + PIVOT_OPTIONS)['answer'], 'Option D: 0')

    def test_fractional_inverse_and_reversed_product(self):
        inverse = INVERSE.replace(r'2&1\\5&3', r'2&0\\0&4')
        answer = r'$\begin{bmatrix}\frac{1}{2}&0\\0&0.25\end{bmatrix}$'
        options = '\nA. [[2,0],[0,4]]\nB. ' + answer
        self.assertEqual(solve_matrix_choice(inverse + options)['answer'], f'Option B: {answer}')
        reversed_product = PRODUCT.replace('$AB$', '$BA$')
        self.assertEqual(solve_matrix_choice(reversed_product + PRODUCT_OPTIONS)['answer'], 'Option A: $m = q$')

    def test_incomplete_ambiguous_or_unsupported_questions_fall_back(self):
        cases = (
            PRODUCT + PRODUCT_OPTIONS.replace('$m = p$', '$p = n$'),
            PRODUCT + PRODUCT_OPTIONS.replace('C. ', 'E. '),
            PRODUCT + PRODUCT_OPTIONS.replace('$n = p$', '$n = n$'),
            PRODUCT + '\nSelect ALL correct options.' + PRODUCT_OPTIONS,
            PRODUCT + '\nComplete code snippets:\nnot part of the question' + PRODUCT_OPTIONS,
            INVERSE.replace(r'2&1\\5&3', r'2&1\\4&2') + '\nA. ' + INVERSE_ANSWER + '\nB. [[2,0],[0,4]]',
            PIVOTS + '[[1,1],[0,1]]' + PIVOT_OPTIONS,
            PIVOTS + '[[0,0],[0,1]]' + PIVOT_OPTIONS,
            PIVOTS + '[[1,0],[0,1]]' + PIVOT_OPTIONS.replace('C. 3', 'C. 2'),
        )
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(solve_matrix_choice(text))


class MatrixVerificationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.messages = [
            {'role': 'system', 'content': 'Solve.'},
            {'role': 'user', 'content': r'Find the inverse of $\begin{bmatrix}2&1\\5&3\end{bmatrix}$.'},
        ]
        self.results = json.dumps([{
            'type': 'mcq', 'answer': r'Option B: $\begin{bmatrix}3&-1\\-5&2\end{bmatrix}$',
        }])

    def response(self, answer):
        return json.dumps({'readable': True, 'answers': [{'id': 1, 'answer': answer}]})

    async def test_text_retries_incomplete_check_and_accepts_equivalent_matrix(self):
        complete = AsyncMock(side_effect=['{}', self.response('B. [[3, −1], [-5, 2]]')])
        await cross_check_text_answers(self.messages, self.results, complete)
        self.assertEqual(complete.await_count, 2)
        self.assertNotIn('Option B:', complete.await_args.args[0][-1]['content'])

    async def test_vision_accepts_equivalent_matrix_but_rejects_different_order(self):
        complete = AsyncMock(return_value=self.response('B. [[3,-1],[-5,2]]'))
        self.assertEqual(await cross_check_visual_answers(
            self.messages, self.results, 'test', complete, require_agreement=True), self.results)
        with self.assertRaises(VisionUnconfirmedError):
            await cross_check_visual_answers(
                self.messages, self.results, 'test',
                AsyncMock(return_value=self.response('B. [[3,-5],[-1,2]]')), require_agreement=True)

    async def test_text_falls_back_when_both_checks_are_incomplete(self):
        complete = AsyncMock(return_value='{}')
        # When both independent verifications return unparseable JSON, the
        # primary answer is delivered instead of blocking with a 422 error.
        result = await cross_check_text_answers(self.messages, self.results, complete)
        self.assertEqual(result, self.results)
        self.assertEqual(complete.await_count, 2)

    async def test_linked_blank_requires_agreement_on_one_displayed_choice(self):
        text = ('The phone began to (1) ____.\n\nWhich word best fits blank (1)?\n'
                'Question format: select one answer.\nA. ring\nB. red\nC. chair')
        results = json.dumps([{'type': 'mcq', 'answer': 'Option A: ring'}])
        agree = AsyncMock(return_value=self.response('ring'))
        checked = await cross_check_text_answers([], results, agree, question_text=text, require_agreement=True)
        self.assertEqual(json.loads(checked)[0]['answer'], 'Option A: ring')

        for checks in [['{}', '{}'], [self.response('Option B: red'), self.response('Option C: chair')]]:
            with self.subTest(checks=checks), self.assertRaises(VisionUnconfirmedError):
                await cross_check_text_answers([], results, AsyncMock(side_effect=checks),
                                               question_text=text, require_agreement=True)

    async def test_displayed_choice_agreement_uses_original_option_text(self):
        text = ('Which condition identifies a full traversal of a circular linked list?\n'
                'Question format: select one answer.\nA. current == head after the first visit\n'
                'B. current->next == nullptr\nC. current->next == head immediately\nD. current == nullptr')
        initial = {'type': 'mcq', 'answer': 'Option A', 'reasoning': 'Same node reached again.'}
        complete = AsyncMock(return_value=self.response('current == head after the first visit'))
        result = await cross_check_text_answers([], json.dumps([initial]), complete, question_text=text)
        self.assertEqual(json.loads(result)[0]['answer'], 'Option A: current == head after the first visit')
        complete.assert_awaited_once()

        initial.update(answer='Option C: current->next == head immediately')
        complete = AsyncMock(side_effect=[self.response('Option A'), self.response('A. current == head after the first visit')])
        result = await cross_check_text_answers([], json.dumps([initial]), complete, question_text=text)
        self.assertEqual(json.loads(result), [{'type': 'mcq', 'answer': 'Option A: current == head after the first visit'}])
        self.assertEqual(complete.await_count, 2)

        complete = AsyncMock(side_effect=[self.response('Option A'), self.response('Option B: current == head after the first visit')])
        with self.assertRaises(VisionUnconfirmedError):
            await cross_check_text_answers([], json.dumps([initial]), complete, question_text=text)

    async def test_complexity_answer_preserves_the_displayed_option_after_verification(self):
        text = 'How long does merging take?\nQuestion format: select one answer.\nA. O(N log M)\nB. \x60O(N + M)\x60'
        primary = json.dumps([{'type': 'mcq', 'answer': 'Option B: O(N+M)'}])
        verified = AsyncMock(return_value=self.response('O(N + M)'))
        result = await cross_check_text_answers([], primary, verified, question_text=text)
        self.assertEqual(json.loads(result)[0]['answer'], 'Option B: \x60O(N + M)\x60')
        with self.assertRaises(VisionUnconfirmedError):
            await cross_check_text_answers([], primary, AsyncMock(side_effect=[self.response('O(N log M)'), self.response('O(N*M)')]),
                                           question_text=text, require_agreement=True)

    async def test_sorted_merge_steps_are_solved_locally_in_displayed_number_order(self):
        text = ('Rearrange the steps to merge two sorted linked lists:\nReorder ALL items. Return a permutation.\n'
                '1. Create a dummy node to serve as the head of the merged list\n'
                '2. Traverse both lists simultaneously\n'
                '3. Compare elements of both lists and link the smaller node to the merged list\n'
                '4. Initialize pointers for the first and second list\n'
                '5. Return the merged list starting from the next of the dummy node\n'
                '6. Append remaining nodes of either list to the merged list')
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            result = await main.solve_questions(main.PageContent(
                text=text, url='https://example.test', practice_type='mcq', verify_answer=True))
            self.assertTrue(result['answer_verified'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], [4, 1, 2, 3, 6, 5])
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_pseudocode_questions_use_the_constructor_and_actual_loop(self):
        snippet = ('\nComplete code snippets:\nf(Node a,Node b)\n'
                   'temp1=a\ntemp2=b\ncarry=0\nans=new Node(-1)\ncur=ans\n'
                   'while(temp1!=null || temp2!=null)\n'
                   '  if(temp1!=null)\n    temp1=temp1->next\n'
                   '  if(temp2!=null)\n    temp2=temp2->next\nreturn ans->next\n'
                   'Question format: select one answer.\n')
        cases = [
            ('In the pseudo code, what is the initial value of the ans node?' + snippet
             + 'A. 0\nB. 1\nC. -1\nD. Null', 'Option C: -1'),
            ('What is the time complexity of the below pseudo code where size of linked list a and b are m and n respectively?'
             + snippet + 'A. O(1)\nB. O(log(min(m, n)))\nC. O(max(m, n))\nD. O(m + n)', 'Option C: O(max(m, n))'),
            ('In the mergeTwoLists function, what happens if temp1→data is less than or equal to temp2→data ?\n'
             'Complete code snippets:\nmergeTwoLists(head1, head2) {\n'
             'if(temp1->data <= temp2->data) {\ncur->next = temp\ntemp1 = temp1->next\n}\n'
             'Question format: select one answer.\nA. The function returns temp1\nB. temp1 is discarded\n'
             'C. temp1 is linked to the merged list and temp1 is moved to the next node\nD. temp2 is added',
             'Option C: temp1 is linked to the merged list and temp1 is moved to the next node'),
        ]
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq:
            for text, expected in cases:
                with self.subTest(expected=expected):
                    result = await main.solve_questions(main.PageContent(
                        text=text, url='https://example.test', practice_type='mcq', verify_answer=True))
                    self.assertEqual(json.loads(result['results'])[0]['answer'], expected)
                    self.assertTrue(result['answer_verified'])
            groq.assert_not_awaited()

    async def test_stack_empty_solves_every_display_order_without_a_provider(self):
        steps = ('Check if the top pointer is equal to -1',
                 'Return true if the top pointer is -1', 'Return false otherwise')
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            for displayed in permutations(steps):
                text = 'Arrange the steps in the correct order for the empty() operation.\nReorder ALL items.\n'
                text += '\n'.join(f'{index}. {step}' for index, step in enumerate(displayed, 1))
                with self.subTest(displayed=displayed):
                    result = await main.solve_questions(main.PageContent(
                        text=text, url='https://example.test', practice_type='mcq', verify_answer=True))
                    self.assertTrue(result['answer_verified'])
                    self.assertEqual(json.loads(result['results'])[0]['answer'], [displayed.index(step) + 1 for step in steps])
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_ordering_retries_disagreement_and_requires_every_displayed_step(self):
        text = 'Arrange the tasks.\nReorder ALL items. Return a permutation.\n1. Build\n2. Design\n3. Check'
        primary = json.dumps([{'type': 'mcq', 'answer': [1, 2, 3]}])
        complete = AsyncMock(side_effect=[self.response([2, 3, 1]), self.response('[1, 3, 2]')])
        result = await cross_check_text_answers([], primary, complete, question_text=text)
        self.assertEqual(json.loads(result)[0]['answer'], [2, 1, 3])
        self.assertEqual(complete.await_count, 2)
        self.assertIn('1. Check\n2. Design\n3. Build', complete.await_args_list[0].args[0][1]['content'])
        self.assertIn('1. Design\n2. Check\n3. Build', complete.await_args_list[1].args[0][1]['content'])

        for answers in [([1, 2], [1, 2]), ([2, 1, 1], [2, 1, 1]), ([2, 1, 3], [3, 2, 1]),
                        ([1, 2, 3], [1, 2, 3])]:
            with self.subTest(answers=answers), self.assertRaises(VisionUnconfirmedError):
                await cross_check_text_answers([], primary, AsyncMock(side_effect=list(map(self.response, answers))),
                                               question_text=text)

    async def test_solve_route_requires_agreement_for_one_word_blanks(self):
        question = 'Leo comes (1) ____ Canada.\n\nWhich word best fits blank (1)?\nQuestion format: one word.'
        request = main.PageContent(text=question, url='https://example.test', practice_type='mcq', require_answer_agreement=True)
        primary = json.dumps([{'type': 'mcq', 'question': 'Which word best fits blank (1)?', 'answer': 'from'}])
        with patch.object(main, 'try_groq', AsyncMock(side_effect=[primary, self.response('From')])) as groq, \
             patch.object(main, '_groq_disabled_until', 0):
            result = await main.solve_questions(request)
            self.assertTrue(result['answer_agreement'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], 'from')
            self.assertIn('exactly one word', groq.await_args_list[0].args[0][0]['content'])

        for check in [self.response('away from'), self.response('in'), '{}']:
            with self.subTest(check=check), self.assertRaises(VisionUnconfirmedError):
                await cross_check_text_answers([], primary, AsyncMock(side_effect=[check, '{}']),
                                               question_text=question, require_agreement=True)

    async def test_sentence_transformation_verifies_the_phrase_and_required_word(self):
        text = ('Tom is not old enough to drive a car.\nTOO\nTom is ____ a car.\n'
                'Question format: 2 to 5 words including the given word TOO.')
        for answer, valid in [('too young to drive', True), ('young to drive', False),
                              ('too', False), ('much too young to be driving', False), ('too young to drive.', False)]:
            primary = json.dumps([{'type': 'mcq', 'answer': answer}])
            verify = AsyncMock(return_value=self.response(answer.upper()))
            with self.subTest(answer=answer):
                if valid:
                    self.assertEqual(await cross_check_text_answers([], primary, verify, question_text=text,
                                                                    require_agreement=True), primary)
                else:
                    with self.assertRaises(VisionUnconfirmedError):
                        await cross_check_text_answers([], primary, verify, question_text=text, require_agreement=True)

    async def test_binary_matrix_operations_solve_locally_and_match_array_options(self):
        text = (
            'If A = [[2,0,-3],[1,4,5],[-1,2,6]], B = [[3,-2,1],[0,1,-4],[5,-1,2]]. Find A + B.\n'
            'Question format: select one answer.\n'
            'A. [[1,2,-4],[1,3,9],[-6,3,4]]\n'
            'B. [[5,-2,-2],[1,5,1],[4,1,8]]'
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq:
            result = await main.solve_questions(main.PageContent(
                text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
            ))
            self.assertTrue(result['answer_verified'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], 'Option B: [[5,-2,-2],[1,5,1],[4,1,8]]')
            groq.assert_not_awaited()

        primary = json.dumps([{'type': 'mcq', 'answer': r'Option B: \begin{bmatrix}5 & -2 & -2 \\ 1 & 5 & 1 \\ 4 & 1 & 8\end{bmatrix}'}])
        verify = AsyncMock(return_value=self.response('B. [[5.0,-2,-2],[1,5,1],[4,1,8]]'))
        checked = await cross_check_text_answers(
            [{'role': 'system', 'content': 's'}, {'role': 'user', 'content': text}],
            primary, verify, question_text=text,
        )
        self.assertEqual(json.loads(checked)[0]['answer'], 'Option B: [[5,-2,-2],[1,5,1],[4,1,8]]')

    async def test_katex_fraction_and_exponent_options_bind_across_equivalent_notation(self):
        text = (
            'If det(A) = 5 and adj(A) = B, then the inverse of A is:\n'
            'Question format: select one answer.\n'
            'A. 5B\n'
            'B. \\frac{1}{5} B\n'
            'C. B^{-1}\n'
            'D. AB'
        )
        primary = json.dumps([{'type': 'mcq', 'answer': 'Option B: 1/5 B'}])
        checked = await cross_check_text_answers(
            [{'role': 'system', 'content': 's'}, {'role': 'user', 'content': text}],
            primary, AsyncMock(return_value=self.response('Option B: (1/5)B')), question_text=text,
        )
        self.assertEqual(json.loads(checked)[0]['answer'], 'Option B: \\frac{1}{5} B')

        from vision_images import bind_displayed_choice
        choices = {'A': '5B', 'B': r'\frac{1}{5} B', 'C': r'B^{-1}', 'D': 'AB'}
        self.assertIsNone(bind_displayed_choice('Option A: 1/5 B', choices, matrix_math=False))
        with self.assertRaises(VisionUnconfirmedError):
            await cross_check_text_answers(
                [{'role': 'system', 'content': 's'}, {'role': 'user', 'content': text}],
                primary, AsyncMock(side_effect=[self.response('Option A: 1/5 B'), self.response('Option A: 1/5 B')]),
                question_text=text, require_agreement=True,
            )

    async def test_3x3_determinant_solves_locally_without_a_provider(self):
        text = (
            'Find the determinant of the matrix A = [[2,1,0],[1,3,2],[0,1,1]]\n'
            'Question format: select one answer.\n'
            'A. 1\nB. 2\nC. 3\nD. 4'
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            result = await main.solve_questions(main.PageContent(
                text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
            ))
            self.assertTrue(result['answer_verified'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], 'Option A: 1')
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_row_operation_arrows_and_subscripts_agree_across_notation(self):
        text = (
            'Given the matrix [[2,1,-1],[4,3,0]]. Which row operation eliminates the entry below the pivot in column 1?\n'
            'Question format: select one answer.\n'
            'A. R_2 \\rightarrow R_2 - R_1\n'
            'B. R_2 \\rightarrow R_2 - 2R_1\n'
            'C. R_1 \\rightarrow R_1 - 2R_2\n'
            'D. R_2 \\rightarrow 2R_2 - R_1'
        )
        primary = json.dumps([{'type': 'mcq', 'answer': 'Option B: R_2 -> R_2 - 2R_1'}])
        checked = await cross_check_text_answers(
            [{'role': 'system', 'content': 's'}, {'role': 'user', 'content': text}],
            primary, AsyncMock(return_value=self.response('Option B: R₂ → R₂ − 2R₁')), question_text=text,
        )
        self.assertEqual(json.loads(checked)[0]['answer'], 'Option B: R_2 \\rightarrow R_2 - 2R_1')

    async def test_transpose_trace_linear_combination_and_3x3_inverse_solve_locally(self):
        cases = (
            (
                'If A = [[1,2,3],[4,5,6]]. Find A^T.\nQuestion format: select one answer.\n'
                'A. [[1,4],[2,5],[3,6]]\nB. [[1,2],[3,4],[5,6]]',
                'Option A: [[1,4],[2,5],[3,6]]',
            ),
            (
                'Find the trace of matrix A = [[4,1],[1,6]].\nQuestion format: select one answer.\nA. 12\nB. 10',
                'Option B: 10',
            ),
            (
                'If A = [[1,2],[3,4]], B = [[2,0],[1,1]]. Find 2A - B.\nQuestion format: select one answer.\n'
                'A. [[0,4],[5,7]]\nB. [[0,4],[7,5]]',
                'Option A: [[0,4],[5,7]]',
            ),
            (
                'If A = [[1,0,0],[0,2,0],[0,0,4]]. Find A^{-1}.\nQuestion format: select one answer.\n'
                'A. [[1,0,0],[0,0.5,0],[0,0,0.25]]\nB. [[1,0,0],[0,2,0],[0,0,4]]',
                'Option A: [[1,0,0],[0,0.5,0],[0,0,0.25]]',
            ),
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            for text, expected in cases:
                with self.subTest(expected=expected):
                    result = await main.solve_questions(main.PageContent(
                        text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
                    ))
                    self.assertTrue(result['answer_verified'])
                    self.assertEqual(json.loads(result['results'])[0]['answer'], expected)
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_open_ended_prose_allows_compatible_wording_but_rejects_number_mismatch(self):
        primary = json.dumps([{'type': 'mcq', 'answer': 'HTTP uses TCP port 80 for stateless web communication.'}])
        compatible = AsyncMock(return_value=self.response('Stateless web communication over TCP port 80 uses HTTP protocol.'))
        checked = await cross_check_text_answers([], primary, compatible, question_text='Explain HTTP.')
        self.assertEqual(checked, primary)

        mismatch = AsyncMock(side_effect=[
            self.response('HTTP uses TCP port 443 for stateless web communication.'),
            self.response('HTTP uses TCP port 8080 for stateless web communication.'),
        ])
        with self.assertRaises(VisionUnconfirmedError):
            await cross_check_text_answers([], primary, mismatch, question_text='Explain HTTP.')

        polarity_mismatch = AsyncMock(side_effect=[
            self.response('HTTP does not use TCP port 80 for stateless web communication.'),
            self.response('HTTP never uses TCP port 80 for stateless web communication.'),
        ])
        with self.assertRaises(VisionUnconfirmedError):
            await cross_check_text_answers([], primary, polarity_mismatch, question_text='Explain HTTP.')

    async def test_bst_successor_and_predecessor_ordering_solve_locally(self):
        text = (
            'Rearrange the steps to find the successor of given target element in a BST.\n'
            'Reorder ALL items. Return a permutation.\n'
            '1. root = root -> right\n'
            '2. successor = null\n'
            '3. else\n'
            '4. while (root)\n'
            '5. root = root -> left\n'
            '6. if (root -> data > target)\n'
            '7. successor = root'
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            result = await main.solve_questions(main.PageContent(
                text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
            ))
            self.assertTrue(result['answer_verified'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], [2, 4, 6, 7, 5, 3, 1])
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_ascii_bst_deletion_free_response_solves_locally(self):
        pred_code = (
            'Node* deletionBST(Node* root, int target) {\n'
            '  if (!root) return nullptr;\n'
            '  if (target < root->data) { root->left = deletionBST(root->left, target); return root; }\n'
            '  if (target > root->data) { root->right = deletionBST(root->right, target); return root; }\n'
            '  if (!root->left) return root->right;\n'
            '  if (!root->right) return root->left;\n'
            '  Node* succ = root->right;\n'
            '  while (succ->left) succ = succ->left;\n'
            '  root->data = succ->data;\n'
            '  root->right = deletionBST(root->right, succ->data);\n'
            '  return root;\n'
            '}\n'
        )
        ascii_tree = (
            '        20\n'
            '       /  \\\n'
            '     10    30\n'
            '    /  \\  /  \\\n'
            '   5  15 25  35\n'
            '      / \\\n'
            '    12  18\n'
        )
        text = (
            'In the given pseudo-code, what will be the level order output if node 12 is deleted in the given input?\n'
            + ascii_tree
            + '\nComplete code snippets:\n' + pred_code
            + '\nQuestion format: Free response. Return only the exact value.'
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            result = await main.solve_questions(main.PageContent(
                text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
            ))
            self.assertTrue(result['answer_verified'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], '20 10 30 5 15 25 35 18')
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_and_phrasing_det_call_matrix_power_and_agreement_use_local_solver(self):
        cases = (
            (
                'If A = [[1,2],[3,4]] and B = [[2,0],[1,1]], find 2A - B.\nA. [[0,4],[5,7]]\nB. [[0,4],[5,8]]',
                'aptitude',
                'Option A: [[0,4],[5,7]]',
            ),
            (
                'Given A = [[2,1],[1,3]]. Find det(A).\nA. 5\nB. 7',
                'mcq',
                'Option A: 5',
            ),
            (
                'If A = [[1,2],[0,1]]. Calculate A^2.\nA. [[1,4],[0,1]]\nB. [[1,2],[0,1]]',
                'auto',
                'Option A: [[1,4],[0,1]]',
            ),
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            for text, practice_type, expected in cases:
                with self.subTest(practice_type=practice_type, expected=expected):
                    result = await main.solve_questions(main.PageContent(
                        text=text, url='https://example.test', practice_type=practice_type,
                        verify_answer=True, require_answer_agreement=True,
                    ))
                    self.assertTrue(result['answer_verified'])
                    self.assertTrue(result['answer_agreement'])
                    self.assertEqual(json.loads(result['results'])[0]['answer'], expected)
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_bst_inorder_kth_smallest_solves_deterministically(self):
        steps = (
            'Check if the current node is null',
            'Call inorder for the left subtree',
            'Increment the count',
            'Update ans if count equals k',
            'Call inorder for the right subtree',
        )
        displayed = (steps[0], steps[2], steps[4], steps[3], steps[1])
        text = ('Rearrange the steps in the inorder function to correctly find the Kth smallest element.\n'
                'Reorder ALL items.\n' + '\n'.join(f'{index}. {step}' for index, step in enumerate(displayed, 1)))
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            result = await main.solve_questions(main.PageContent(
                text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
            ))
            self.assertTrue(result['answer_verified'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], [1, 5, 2, 4, 3])
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_bst_deletion_follows_supplied_predecessor_or_successor_code(self):
        prefix = (
            'deletionBST(root, target) {\n'
            '  if (!root) return null\n'
            '  if (target < root->data) { root->left = deletionBST(root->left, target); return root }\n'
            '  else if (target > root->data) { root->right = deletionBST(root->right, target); return root }\n'
            '  if (!root->left) { temp = root->right; delete root; return temp }\n'
            '  else if (!root->right) { temp = root->left; delete root; return temp }\n'
        )
        pred_code = prefix + (
            '  // Two Children Case (predecessor)\n'
            '  temp = root->left; while (temp->right) temp = temp->right\n'
            '  root->data = temp->data\n'
            '  root->left = deletionBST(root->left, temp->data)\n'
            '  return root\n}'
        )
        succ_code = prefix + (
            '  // Two Children Case (successor)\n'
            '  temp = root->right; while (temp->left) temp = temp->left\n'
            '  root->data = temp->data\n'
            '  root->right = deletionBST(root->right, temp->data)\n'
            '  return root\n}'
        )
        cases = (
            (
                'In the given pseudo-code, what will be the level order output if node 15 is deleted in the given input? '
                'root = 10 5 15 3 7 13 17 null null null 11 14 null null\nComplete code snippets:\n' + pred_code +
                '\nQuestion format: select one answer.\n'
                'A. 10 5 13 3 7 14 17 11\nB. 10 5 17 3 7 13 11 14\nC. 10 5 13 3 7 17 11 14\nD. 10 5 14 3 7 13 17 11',
                'Option D: 10 5 14 3 7 13 17 11',
            ),
            (
                'In the given pseudo-code, what will be the level order output if node 15 is deleted in the given input? '
                'root = 10 5 15 3 7 13 17 null null null 11 14 null null\nComplete code snippets:\n' + succ_code +
                '\nQuestion format: select one answer.\n'
                'A. 10 5 13 3 7 14 17 11\nB. 10 5 17 3 7 13 11 14\nC. 10 5 13 3 7 17 11 14\nD. 10 5 14 3 7 13 17 11',
                'Option B: 10 5 17 3 7 13 11 14',
            ),
            (
                'Given the pseudo-code, what will be the level order output if node 10 is deleted in the given input?\n'
                'root = 20 10 30 5 15 25 35\nComplete code snippets:\n' + pred_code +
                '\nQuestion format: select one answer.\n'
                'A. 20 10 30 5 15 25\nB. 20 15 30 5 25 35\nC. 20 10 30 5 15 35\nD. 20 5 30 15 25 35',
                'Option D: 20 5 30 15 25 35',
            ),
            (
                'In the given pseudo-code, what will be the level order output if node 15 is deleted in the given input? '
                'root = 10 5 15 3 7 13 17 null null null 11 14 null null\nComplete code snippets:\n' + pred_code +
                '\nQuestion format: Free response. Return only the exact value.',
                '10 5 14 3 7 13 17 11',
            ),
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            for text, expected in cases:
                with self.subTest(expected=expected):
                    result = await main.solve_questions(main.PageContent(
                        text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
                    ))
                    self.assertTrue(result['answer_verified'])
                    self.assertEqual(json.loads(result['results'])[0]['answer'], expected)
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_open_ended_prose_allows_compatible_wording_but_rejects_number_mismatch(self):
        primary = json.dumps([{'type': 'mcq', 'answer': 'HTTP uses TCP port 80 for stateless web communication.'}])
        compatible = AsyncMock(return_value=self.response('Stateless web communication over TCP port 80 uses HTTP protocol.'))
        checked = await cross_check_text_answers([], primary, compatible, question_text='Explain HTTP.')
        self.assertEqual(checked, primary)

        mismatch = AsyncMock(side_effect=[
            self.response('HTTP uses TCP port 443 for stateless web communication.'),
            self.response('HTTP uses TCP port 8080 for stateless web communication.'),
        ])
        with self.assertRaises(VisionUnconfirmedError):
            await cross_check_text_answers([], primary, mismatch, question_text='Explain HTTP.')

        polarity_mismatch = AsyncMock(side_effect=[
            self.response('HTTP does not use TCP port 80 for stateless web communication.'),
            self.response('HTTP never uses TCP port 80 for stateless web communication.'),
        ])
        with self.assertRaises(VisionUnconfirmedError):
            await cross_check_text_answers([], primary, polarity_mismatch, question_text='Explain HTTP.')

    async def test_bst_successor_and_predecessor_ordering_solve_locally(self):
        text = (
            'Rearrange the steps to find the successor of given target element in a BST.\n'
            'Reorder ALL items. Return a permutation.\n'
            '1. root = root -> right\n'
            '2. successor = null\n'
            '3. else\n'
            '4. while (root)\n'
            '5. root = root -> left\n'
            '6. if (root -> data > target)\n'
            '7. successor = root'
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            result = await main.solve_questions(main.PageContent(
                text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
            ))
            self.assertTrue(result['answer_verified'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], [2, 4, 6, 7, 5, 3, 1])
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_ascii_bst_deletion_free_response_solves_locally(self):
        pred_code = (
            'Node* deletionBST(Node* root, int target) {\n'
            '  if (!root) return nullptr;\n'
            '  if (target < root->data) { root->left = deletionBST(root->left, target); return root; }\n'
            '  if (target > root->data) { root->right = deletionBST(root->right, target); return root; }\n'
            '  if (!root->left) return root->right;\n'
            '  if (!root->right) return root->left;\n'
            '  Node* succ = root->right;\n'
            '  while (succ->left) succ = succ->left;\n'
            '  root->data = succ->data;\n'
            '  root->right = deletionBST(root->right, succ->data);\n'
            '  return root;\n'
            '}\n'
        )
        ascii_tree = (
            '        20\n'
            '       /  \\\n'
            '     10    30\n'
            '    /  \\  /  \\\n'
            '   5  15 25  35\n'
            '      / \\\n'
            '    12  18\n'
        )
        text = (
            'In the given pseudo-code, what will be the level order output if node 12 is deleted in the given input?\n'
            + ascii_tree
            + '\nComplete code snippets:\n' + pred_code
            + '\nQuestion format: Free response. Return only the exact value.'
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            result = await main.solve_questions(main.PageContent(
                text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
            ))
            self.assertTrue(result['answer_verified'])
            self.assertEqual(json.loads(result['results'])[0]['answer'], '20 10 30 5 15 25 35 18')
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_bst_deletion_and_bst_operations_solve_deterministically(self):
        pred_code = (
            'deletionBST(root, target) {\n'
            '  if (!root) return null;\n'
            '  if (target < root->data) root->left = deletionBST(root->left, target);\n'
            '  else if (target > root->data) root->right = deletionBST(root->right, target);\n'
            '  else {\n'
            '    if (!root->left) return root->right;\n'
            '    if (!root->right) return root->left;\n'
            '    temp = root->left; while (temp->right) temp = temp->right;\n'
            '    root->data = temp->data; root->left = deletionBST(root->left, temp->data);\n'
            '  }\n  return root;\n}'
        )
        tabbed_tree = (
            '\t\t20\n'
            '\t   /  \\\n'
            '\t 10    30\n'
            '\t/  \\  /  \\\n'
            '   5  15 25  35\n'
            '\t  / \\\n'
            '\t12  18\n'
        )
        cases = (
            (
                'Given the pseudo-code, what will be the level order output after deleting node 12?\n'
                + tabbed_tree + '\nComplete code snippets:\n' + pred_code +
                '\nQuestion format: Free response. Return only the exact value.',
                '20 10 30 5 15 25 35 18',
            ),
            (
                'Consider a BST with node values 15 10 20 8 12 17 25 6 null 11 null 16 null null 27 . '
                'What will be the inorder traversal of this tree after inserting the value 13 ?\n'
                'Question format: select one answer.\n'
                'A. 6, 8, 11, 10, 12, 13, 15, 16, 17, 20, 25, 27\n'
                'B. 6, 8, 10, 11, 12, 13, 16, 15, 17, 20, 25, 27\n'
                'C. 6, 8, 10, 11, 12, 13, 15, 16, 17, 20, 25, 27\n'
                'D. 6, 8, 10, 11, 13, 12, 15, 16, 17, 20, 25, 27',
                'Option C: 6, 8, 10, 11, 12, 13, 15, 16, 17, 20, 25, 27',
            ),
            (
                'After inserting the value 12 into the following BST, what will be the right child of the node with value 10?\n'
                'Complete code snippets:\n10 5 15 3 7 null 18\n'
                'Question format: select one answer.\nA. 3\nB. 12\nC. 15\nD. 7',
                'Option C: 15',
            ),
            (
                'After inserting the value 21 into the BST 30 20 40 10 25, what will be the level order traversal of the tree?\n'
                'Question format: Free response. Return only the exact value.',
                '30 20 40 10 25 21',
            ),
            (
                'Construct a BST by inserting the elements 10, 5, 15, 3, 7 in order. What is the 2nd smallest element?\n'
                'Question format: select one answer.\nA. 3\nB. 5\nC. 7\nD. 10',
                'Option B: 5',
            ),
        )
        with patch.object(main, 'try_groq', new_callable=AsyncMock) as groq, \
             patch.object(main, 'try_ollama', new_callable=AsyncMock) as ollama:
            for text, expected in cases:
                with self.subTest(expected=expected):
                    result = await main.solve_questions(main.PageContent(
                        text=text, url='https://example.test', practice_type='mcq', verify_answer=True,
                    ))
                    self.assertTrue(result['answer_verified'])
                    self.assertEqual(json.loads(result['results'])[0]['answer'], expected)
            groq.assert_not_awaited()
            ollama.assert_not_awaited()

    async def test_primary_model_breaks_tie_against_weaker_verifier_and_rejects_mismatched_letter(self):
        question = 'Which node is root?\nQuestion format: select one answer.\nA. 10\nB. 12\nC. 15'
        primary = json.dumps([{'type': 'mcq', 'answer': 'Option C: 15', 'reasoning': 'Right child is 15.'}])
        weak_wrong = self.response('Option B: 12')
        wrapped_prose = 'Thinking step by step:\n{"readable":true,"answers":[{"id":1,"answer":"Option C: 15"}]}'
        provider = AsyncMock(side_effect=[primary, f'Reasoning...\n{weak_wrong}', wrapped_prose])
        request = main.PageContent(
            text=question, url='http://localhost/test', practice_type='mcq', verify_answer=True,
        )
        with patch.object(main, 'try_groq', provider), patch.object(main, 'TEXT_MODELS', ['primary-120b', 'weak-27b']):
            result = await main.solve_questions(request)
        self.assertEqual([call.kwargs['model'] for call in provider.await_args_list], ['primary-120b', 'weak-27b', 'primary-120b'])
        self.assertEqual(json.loads(result['results'])[0]['answer'], 'Option C: 15')

        mismatched = json.dumps([{'type': 'mcq', 'answer': 'Option A: 15'}])
        with self.assertRaises(VisionUnconfirmedError):
            await cross_check_text_answers([], mismatched, AsyncMock(return_value='{}'), question_text=question)
