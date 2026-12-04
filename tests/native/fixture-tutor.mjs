import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const question = (prompt, numericAnswer) => ({
  question: prompt,
  rubric: 'Relates the acceleration to net force divided by mass.',
  hint: 'Identify the force and the mass before dividing.',
  solution: 'Divide the given net force by the mass.',
  numericAnswer,
});
export async function startFixtureTutor() {
  const tasks = [];
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, undefined);
      let body = '';
      for await (const b of req) {
        body += b;
        assert.ok(body.length < 100000);
      }
      assert.ok(
        !body.includes('The net force is 6 N east.'),
        'Answer key leaked',
      );
      const input = JSON.parse(body);
      assert.equal(input.model, 'synthetic-course-tutor');
      assert.ok(!input.tools?.length);
      const task = JSON.parse(
        input.messages.find((m) => m.role === 'user').content,
      );
      assert.equal(task.task, 'lesson');
      tasks.push(task.task);
      const slide = task.excerpts.find((s) =>
        s.title.includes('Lecture-slides.pdf'),
      );
      assert.ok(slide, 'Lesson request lacks the expected PDF slide');
      const content = JSON.stringify({
        plan: {
          diagnostic: question(
            'What changes in the motion of a puck subject to an eastward force?',
            null,
          ),
          explanation:
            'A resultant force changes the velocity of a moving object.',
          workedExample:
            'Synthetic worked example: a 6 kg cart under a 12 N push accelerates at 2 metres per second squared.',
          practice: question(
            'A 2 kg cart is pushed by 8 N. Enter its acceleration in metres per second squared.',
            4,
          ),
          transfer: question(
            'A 5 kg space probe experiences 15 N of thrust. Enter its acceleration in metres per second squared.',
            3,
          ),
          review: question(
            'A bicycle has 24 kg of moving mass. What net force gives an acceleration of 2 metres per second squared? Enter newtons.',
            48,
          ),
        },
        sourceIds: [slide.id],
      });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [{ index: 0, delta: { content }, finish_reason: null }],
          }) +
          '\n\n',
      );
      res.end(
        'data: ' +
          JSON.stringify({
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          }) +
          '\n\ndata: [DONE]\n\n',
      );
    } catch (e) {
      res.writeHead(400);
      res.end(String(e));
    }
  });
  await new Promise((ok, fail) =>
    server.once('error', fail).listen(0, '127.0.0.1', ok),
  );
  return {
    port: server.address().port,
    tasks,
    close: () => new Promise((ok) => server.close(ok)),
  };
}
