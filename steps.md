docker build -t yahya94812/final-campus-cloud-pro:latest .
docker push yahya94812/final-campus-cloud-pro:latest

docker run -d -p 3000:80 yahya94812/final-campus-cloud-pro:latest