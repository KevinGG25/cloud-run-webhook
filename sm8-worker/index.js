import http from 'http';

const srv = http.createServer((req, res) => {
  res.writeHead(200, {'content-type':'application/json'});
  res.end('{"worker":"ok"}');
});

srv.listen(process.env.PORT || 8080, () => console.log('sm8-worker listening'));
